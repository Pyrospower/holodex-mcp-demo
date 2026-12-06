#!/usr/bin/env node
/* Minimal Holodex MCP Server (TypeScript)
 * Tools:
 *  - get-live-and-upcoming
 *  - search-videos
 *  - get-channel
 *  - get-collabs-and-clips
 *
 * Transport: stdio
 * SECURITY: never log the API key; validate inputs; return agent-friendly errors.
 * stdout is the JSON-RPC channel: log with console.error only.
 */

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";
import HolodexApiClient from "@holores/holodex";
import type {
  Video,
  VideoSearchQuery,
} from "@holores/holodex/dist/types.js";

const API_KEY = process.env.HOLODEX_API_KEY;
if (!API_KEY) {
  console.error("Missing HOLODEX_API_KEY environment variable");
  process.exit(1);
}

const holodex = new HolodexApiClient({
  apiKey: API_KEY,
  // Optional override; the client defaults to https://holodex.net/api/v2
  url: process.env.HOLODEX_API_BASE || undefined,
});

// ------------ Result helpers ------------
function ok(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

type ToolErrorPayload = {
  error: "AUTH" | "RATE_LIMIT" | "NOT_FOUND" | "UPSTREAM";
  message: string;
  retryable: boolean;
  next_steps?: string;
};

function fail(payload: ToolErrorPayload) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    isError: true,
  };
}

// Map a thrown error (usually an Axios error from the Holodex client) to an
// actionable tool error. Holodex answers 403 for a missing or invalid API key.
function describeError(error: unknown): ToolErrorPayload {
  const status = (error as { response?: { status?: number } })?.response
    ?.status;
  const message = error instanceof Error ? error.message : String(error);

  if (status === 401 || status === 403) {
    return {
      error: "AUTH",
      message: "Holodex rejected the API key",
      retryable: false,
      next_steps: "Check the HOLODEX_API_KEY configured for this server",
    };
  }
  if (status === 404) {
    return {
      error: "NOT_FOUND",
      message: "Holodex has no resource matching this request",
      retryable: false,
      next_steps: "Check the channel id (a YouTube channel id, 'UC...')",
    };
  }
  if (status === 429) {
    return {
      error: "RATE_LIMIT",
      message: "Throttled by Holodex",
      retryable: true,
      next_steps: "Wait a few seconds before retrying",
    };
  }
  return { error: "UPSTREAM", message, retryable: true };
}

// ------------ Output shaping ------------
// The Holodex client returns camelCase videos with Date fields, but passes the
// nested `channel` object through untouched (snake_case, may carry `org`).
type HolodexVideo = Video & {
  channel?: {
    id?: string;
    name?: string;
    english_name?: string;
    englishName?: string;
    org?: string;
  };
};

function iso(date: Date | undefined): string | undefined {
  return date instanceof Date && !Number.isNaN(date.getTime())
    ? date.toISOString()
    : undefined;
}

// Normalize a video item to a compact shape for agents
function compactVideo(v: HolodexVideo) {
  return {
    id: v.id,
    title: v.title,
    status: v.status, // new | upcoming | live | past | missing
    type: v.type, // stream | clip
    topic: v.topicId,
    channelId: v.channelId ?? v.channel?.id,
    channelName: v.channel?.name,
    channelEnglishName: v.channel?.english_name ?? v.channel?.englishName,
    org: v.channel?.org,
    start: iso(v.startScheduled ?? v.availableAt ?? v.startActual),
    end: iso(v.endActual),
    publishedAt: iso(v.publishedAt),
    liveViewers: v.liveViewers,
  };
}

// ------------ Zod schemas for tool inputs ------------
const limit = z
  .number()
  .int()
  .min(1)
  .max(50)
  .default(25)
  .describe("Maximum number of results (1-50)");
const offset = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe("Number of results to skip, for pagination");
const org = z
  .string()
  .describe(
    "Organization name as listed on Holodex, e.g. 'Hololive'. Results may also include videos from other channels that feature a talent of this organization (collabs, clips); check each result's 'org' to tell them apart"
  );
const lang = z
  .string()
  .describe(
    "Comma-separated language codes used to filter clips, e.g. 'en,ja'"
  );
const channelId = z
  .string()
  .describe("YouTube channel id, e.g. 'UCl_gCybOJRIgOXw6Qb4qJzQ'");

const LiveUpcomingSchema = z.object({
  org: org.optional(),
  lang: lang.optional(),
  topic: z.string().optional().describe("Topic id, e.g. 'singing'"),
  max_upcoming_hours: z
    .number()
    .min(1)
    .max(168)
    .default(48)
    .describe("Ignore upcoming streams scheduled further ahead than this"),
  limit,
  offset,
});

const SearchVideosSchema = z
  .object({
    q: z
      .string()
      .min(1)
      .optional()
      .describe("Text to look for in video titles and descriptions"),
    type: z.enum(["stream", "clip"]).optional().describe("Kind of video"),
    status: z
      .enum(["new", "upcoming", "live", "past", "missing"])
      .optional()
      .describe("Video status. Cannot be combined with 'q'"),
    org: org.optional(),
    lang: lang.optional(),
    channel_id: channelId
      .optional()
      .describe("Only videos uploaded by this YouTube channel id"),
    mentioned_channel_id: channelId
      .optional()
      .describe(
        "Only videos mentioning this YouTube channel id (collabs, clips). Cannot be combined with 'q'"
      ),
    sort: z
      .enum(["newest", "oldest"])
      .default("newest")
      .describe("Sort by availability date"),
    limit,
    offset,
  })
  .refine((v) => !(v.q && (v.status || v.mentioned_channel_id)), {
    message:
      "'status' and 'mentioned_channel_id' cannot be combined with 'q': drop 'q' or drop these filters",
  });

const GetChannelSchema = z
  .object({
    id: channelId.optional(),
    name: z
      .string()
      .min(1)
      .optional()
      .describe("Channel name to resolve when the id is unknown (best effort)"),
    with_recent: z
      .boolean()
      .default(true)
      .describe("Also return the channel's most recent videos"),
    recent_limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe("How many recent videos to return (1-50)"),
  })
  .refine((v) => v.id || v.name, { message: "Provide either 'id' or 'name'" });

const CollabsClipsSchema = z.object({
  channel_id: channelId,
  include_clips: z
    .boolean()
    .default(true)
    .describe("Return clips made about this channel"),
  include_collabs: z
    .boolean()
    .default(true)
    .describe("Return videos from other channels that mention this channel"),
  limit,
  offset,
});

// All tools only read from the public Holodex API.
const READ_ONLY = { readOnlyHint: true, openWorldHint: true };

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_YEAR_MS = 365 * 24 * ONE_HOUR_MS;

// Helper: resolve channel id from name (best-effort, undocumented endpoint)
async function resolveChannelIdByName(name: string): Promise<string | null> {
  try {
    const results = await holodex.search.autocomplete(name, "channel");
    return results[0]?.value ?? null;
  } catch {
    return null;
  }
}

// ------------ Server setup ------------
function createServer(): McpServer {
  const server = new McpServer(
    {
      name: "holodex-mcp",
      version: "0.2.0",
    },
    {
      instructions:
        "Use this server to retrieve info on Holodex about VTuber streams, clips and channels. Channels are identified by their YouTube channel id; use get-channel with a name to look one up.",
    }
  );

  // Tool 1: get-live-and-upcoming
  server.registerTool(
    "get-live-and-upcoming",
    {
      title: "Live and upcoming streams",
      description:
        "List streams that are currently live or scheduled to start soon, optionally filtered by organization, topic or language.",
      inputSchema: LiveUpcomingSchema,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const data: HolodexVideo[] = await holodex.videos.getLiveUnpaginated({
          org: args.org,
          lang: args.lang,
          topic: args.topic,
          maxUpcomingHours: args.max_upcoming_hours,
          limit: args.limit,
          offset: args.offset,
        });
        // @holores/holodex 1.2.4 sends this parameter under a misspelled name,
        // so enforce the window here as well.
        const cutoff = Date.now() + args.max_upcoming_hours * ONE_HOUR_MS;
        const videos = data.filter(
          (v) =>
            v.status !== "upcoming" ||
            !v.startScheduled ||
            v.startScheduled.getTime() <= cutoff
        );
        return ok(videos.map(compactVideo));
      } catch (error) {
        return fail(describeError(error));
      }
    }
  );

  // Tool 2: search-videos
  server.registerTool(
    "search-videos",
    {
      title: "Search videos",
      description:
        "Search Holodex videos (streams and clips). With 'q', runs a full-text search on titles and descriptions. Without 'q', lists videos from the last year matching the filters. 'status' and 'mentioned_channel_id' are only available without 'q'.",
      inputSchema: SearchVideosSchema,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        // Use the search API when there's a text query
        if (args.q) {
          const data: HolodexVideo[] =
            await holodex.search.searchVideosUnpaginated({
              sort: args.sort,
              lang: args.lang?.split(",").map((code) => code.trim()),
              target: args.type ? [args.type] : undefined,
              // The client types `text` as the literal 'string'
              conditions: [
                { text: args.q },
              ] as unknown as VideoSearchQuery["conditions"],
              channels: args.channel_id ? [args.channel_id] : undefined,
              org: args.org ? [args.org] : undefined,
              limit: args.limit,
              offset: args.offset,
            });
          return ok(data.map(compactVideo));
        }

        // Otherwise use the videos endpoint, whose client requires a date range
        const data: HolodexVideo[] = await holodex.videos.getVideosUnpaginated({
          channelId: args.channel_id,
          mentionedChannelId: args.mentioned_channel_id,
          type: args.type,
          status: args.status,
          org: args.org,
          lang: args.lang,
          limit: args.limit,
          offset: args.offset,
          sort: "available_at",
          order: args.sort === "oldest" ? "asc" : "desc",
          from: new Date(Date.now() - ONE_YEAR_MS),
          to: new Date(Date.now() + ONE_YEAR_MS),
        });
        return ok(data.map(compactVideo));
      } catch (error) {
        return fail(describeError(error));
      }
    }
  );

  // Tool 3: get-channel
  server.registerTool(
    "get-channel",
    {
      title: "Channel details",
      description:
        "Get a channel's profile (organization, subscriber count, description...) and optionally its most recent videos. Provide either 'id' or 'name'.",
      inputSchema: GetChannelSchema,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const id =
          args.id ??
          (args.name ? await resolveChannelIdByName(args.name) : null);
        if (!id) {
          return fail({
            error: "NOT_FOUND",
            message: "Channel not found from provided id/name",
            retryable: false,
            next_steps:
              "Pass a valid 'id' (YouTube channel id) or a more specific 'name'",
          });
        }

        const channel = await holodex.channels.getInfo(id);

        let recent: ReturnType<typeof compactVideo>[] = [];
        if (args.with_recent) {
          const vids: HolodexVideo[] =
            await holodex.videos.getFromChannelWithTypeUnpaginated(
              id,
              "videos",
              { limit: args.recent_limit }
            );
          recent = vids.map(compactVideo);
        }

        return ok({ channel, recent });
      } catch (error) {
        return fail(describeError(error));
      }
    }
  );

  // Tool 4: get-collabs-and-clips
  server.registerTool(
    "get-collabs-and-clips",
    {
      title: "Collabs and clips of a channel",
      description:
        "List clips made about a channel and/or videos from other channels that mention it (collabs).",
      inputSchema: CollabsClipsSchema,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const fetchType = async (
          type: "clips" | "collabs"
        ): Promise<ReturnType<typeof compactVideo>[]> => {
          const vids: HolodexVideo[] =
            await holodex.videos.getFromChannelWithTypeUnpaginated(
              args.channel_id,
              type,
              { limit: args.limit, offset: args.offset }
            );
          return vids.map(compactVideo);
        };

        const [clips, collabs] = await Promise.all([
          args.include_clips ? fetchType("clips") : undefined,
          args.include_collabs ? fetchType("collabs") : undefined,
        ]);

        return ok({ clips, collabs });
      } catch (error) {
        return fail(describeError(error));
      }
    }
  );

  return server;
}

// Start the server on stdio. serveStdio answers both clients on the current
// protocol and clients that still open with the 2025-era `initialize` handshake.
const handle = serveStdio(createServer);
console.error("Holodex MCP server running on stdio");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void handle.close().finally(() => process.exit(0));
  });
}
