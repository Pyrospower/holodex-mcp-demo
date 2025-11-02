/* Minimal Holodex MCP Server (TypeScript)
 * Tools:
 *  - get-live-and-upcoming
 *  - search-videos
 *  - get-channel
 *  - get-collabs-and-clips
 *
 * Transport: stdio
 * SECURITY: never log the API key; validate inputs; return agent-friendly errors.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import HolodexApiClient from "@holores/holodex";

const API_KEY = process.env.HOLODEX_API_KEY;
if (!API_KEY) {
  console.error("Missing HOLODEX_API_KEY environment variable");
  process.exit(1);
}

const holodex = new HolodexApiClient({
  apiKey: API_KEY,
});

// Error wrapper for consistent error responses
function handleError(error: any) {
  if (
    error.message?.includes("401") ||
    error.message?.includes("Unauthorized")
  ) {
    return { error: "AUTH", message: "Invalid API key", retryable: false };
  }
  if (error.message?.includes("429") || error.message?.includes("rate limit")) {
    return {
      error: "RATE_LIMIT",
      message: "Throttled by Holodex",
      retryable: true,
    };
  }
  return {
    error: "UPSTREAM",
    message: error.message || "Unknown error",
    retryable: true,
  };
}

// Normalize a video item to a compact shape for agents
function compactVideo(v: any) {
  return {
    id: v?.id ?? v?.videoId ?? v?.video_id,
    title: v?.title,
    status: v?.status, // live | upcoming | past | etc.
    type: v?.type, // stream | clip
    channelId: v?.channel?.id ?? v?.channel_id,
    channelName: v?.channel?.name,
    org: v?.channel?.org,
    start: v?.start_scheduled ?? v?.available_at ?? v?.start_actual,
    end: v?.end_actual ?? null,
    publishedAt: v?.published_at ?? v?.publishedAt ?? null,
  };
}

// ------------ Zod Schemas for tool inputs ------------
const LiveUpcomingSchema = z.object({
  org: z.string().optional(),
  lang: z.string().optional(), // e.g. 'en,ja'
  topic: z.string().optional(),
  max_upcoming_hours: z.number().min(1).max(168).default(48).optional(),
  limit: z.number().int().min(1).max(50).default(25).optional(),
  offset: z.number().int().min(0).default(0).optional(),
});

const SearchVideosSchema = z.object({
  q: z.string().optional(),
  type: z.enum(["stream", "clip"]).optional(),
  status: z.enum(["new", "upcoming", "live", "past", "missing"]).optional(),
  org: z.string().optional(),
  sort: z.enum(["newest", "oldest", "viewers", "start_scheduled"]).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  limit: z.number().int().min(1).max(50).default(25).optional(),
  offset: z.number().int().min(0).default(0).optional(),
  channel_id: z.string().optional(), // pass-through to Holodex
  mentioned_channel_id: z.string().optional(), // pass-through to Holodex
});

const GetChannelSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(), // fallback: attempt to resolve by name (best-effort)
    with_recent: z.boolean().default(true).optional(),
    recent_limit: z.number().int().min(1).max(50).default(10).optional(),
  })
  .refine((v) => v.id || v.name, { message: "Provide either 'id' or 'name'" });

const CollabsClipsSchema = z.object({
  channel_id: z.string(),
  since: z.string().datetime().optional(),
  until: z.string().datetime().optional(),
  limit: z.number().int().min(1).max(50).default(25).optional(),
  offset: z.number().int().min(0).default(0).optional(),
  include_clips: z.boolean().default(true).optional(),
  include_collabs: z.boolean().default(true).optional(),
});

// ------------ Server setup ------------
const server = new McpServer(
  {
    name: "holodex-mcp",
    version: "0.1.0",
  },
  {
    instructions:
      "Use this server to retrieve info on Holodex about streams and channels.",
  }
);

// Tool 1: get-live-and-upcoming
server.registerTool(
  "get-live-and-upcoming",
  LiveUpcomingSchema,
  async (args) => {
    try {
      const data = await holodex.videos.getLiveUnpaginated({
        org: args.org,
        lang: args.lang,
        topic: args.topic,
        maxUpcomingHours: args.max_upcoming_hours,
        limit: args.limit,
        offset: args.offset,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(data.map(compactVideo), null, 2),
          },
        ],
      };
    } catch (error) {
      const err = handleError(error);
      return {
        content: [{ type: "text", text: JSON.stringify(err, null, 2) }],
        isError: true,
      };
    }
  }
);

// Tool 2: search-videos
server.registerTool("search-videos", SearchVideosSchema, async (args) => {
  try {
    // Use search API when there's a text query
    if (args.q) {
      const data = await holodex.search.searchVideosUnpaginated({
        sort:
          args.sort === "newest"
            ? "newest"
            : args.sort === "oldest"
            ? "oldest"
            : undefined,
        lang: args.lang ? args.lang.split(",") : undefined,
        target: args.type ? [args.type] : undefined,
        conditions: [{ text: args.q }],
        paginated: false,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(data.map(compactVideo), null, 2),
          },
        ],
      };
    }

    // For non-query based searches, use videos endpoint
    // We need to provide from/to dates for VideosQuery
    const params: any = {
      channelId: args.channel_id,
      mentionedChannelId: args.mentioned_channel_id,
      status: args.status,
      org: args.org,
      limit: args.limit,
      offset: args.offset,
      sort: args.sort,
      order: args.order,
    };

    // Add required date fields for VideosQuery (use a wide range if not specified)
    params.from = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000); // 1 year ago
    params.to = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000); // 1 year ahead

    const data = await holodex.videos.getVideosUnpaginated(params);
    return {
      content: [
        { type: "text", text: JSON.stringify(data.map(compactVideo), null, 2) },
      ],
    };
  } catch (error) {
    const err = handleError(error);
    return {
      content: [{ type: "text", text: JSON.stringify(err, null, 2) }],
      isError: true,
    };
  }
});

// Helper: resolve channel id from name (best-effort)
async function resolveChannelIdByName(name: string): Promise<string | null> {
  try {
    const results = await holodex.search.autocomplete(name, "channel");
    if (results && results.length > 0 && results[0].value) {
      return results[0].value;
    }
    return null;
  } catch {
    return null;
  }
}

// Tool 3: get-channel
server.registerTool("get-channel", GetChannelSchema, async (args) => {
  try {
    const id =
      args.id ?? (args.name ? await resolveChannelIdByName(args.name) : null);
    if (!id) {
      const err = {
        error: "NOT_FOUND",
        message: "Channel not found from provided id/name",
        retryable: false,
        next_steps:
          "Pass a valid 'id' (YouTube channel id) or a more specific 'name'",
      };
      return {
        content: [{ type: "text", text: JSON.stringify(err, null, 2) }],
        isError: true,
      };
    }

    const channel = await holodex.channels.getInfo(id);

    let recent: any[] = [];
    if (args.with_recent !== false) {
      const vids = await holodex.videos.getFromChannelWithTypeUnpaginated(
        id,
        "videos",
        {
          limit: args.recent_limit ?? 10,
        }
      );
      recent = vids.map(compactVideo);
    }

    return {
      content: [
        { type: "text", text: JSON.stringify({ channel, recent }, null, 2) },
      ],
    };
  } catch (error) {
    const err = handleError(error);
    return {
      content: [{ type: "text", text: JSON.stringify(err, null, 2) }],
      isError: true,
    };
  }
});

// Tool 4: get-collabs-and-clips
server.registerTool(
  "get-collabs-and-clips",
  CollabsClipsSchema,
  async (args) => {
    try {
      const {
        channel_id,
        include_clips = true,
        include_collabs = true,
        since,
        until,
        limit,
        offset,
      } = args;

      const out: any = {};

      if (include_clips) {
        const clips = await holodex.videos.getFromChannelWithTypeUnpaginated(
          channel_id,
          "clips",
          {
            limit,
            offset,
          }
        );
        out.clips = clips.map(compactVideo);
      }

      if (include_collabs) {
        const collabs = await holodex.videos.getFromChannelWithTypeUnpaginated(
          channel_id,
          "collabs",
          {
            limit,
            offset,
          }
        );
        out.collabs = collabs.map(compactVideo);
      }

      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
      };
    } catch (error) {
      const err = handleError(error);
      return {
        content: [{ type: "text", text: JSON.stringify(err, null, 2) }],
        isError: true,
      };
    }
  }
);

// Start the server on stdio
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Holodex MCP server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
