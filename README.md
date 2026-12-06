# holodex-mcp (minimal)

Minimal [MCP](https://modelcontextprotocol.io) server for [Holodex](https://holodex.net) exposing 4 read-only tools:

| Tool | What it does |
| --- | --- |
| `get-live-and-upcoming` | Streams that are live or scheduled to start soon |
| `search-videos` | Full-text search, or filtered listing, of streams and clips |
| `get-channel` | Channel profile (by id or name) and its recent videos |
| `get-collabs-and-clips` | Clips about a channel and videos from others mentioning it |

Built with the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), served over stdio and packaged for Docker. It answers both clients on the current protocol revision and clients that still use the 2025-era `initialize` handshake.

## Requirements

- Node.js 20.6 or later
- A Holodex API key (from your account settings on https://holodex.net)

## Quickstart (Node)

```bash
# 1) install
npm ci

# 2) build
npm run build

# 3) set your API key
cp .env.example .env   # then fill in HOLODEX_API_KEY

# 4) run
npm start
```

The server talks JSON-RPC on stdout and logs on stderr, so it is meant to be launched by an MCP client rather than used directly.

## Use it from an MCP client

Most clients accept a `mcpServers` entry like this one:

```json
{
  "mcpServers": {
    "holodex": {
      "command": "node",
      "args": ["/absolute/path/to/holodex-mcp-demo/dist/index.js"],
      "env": { "HOLODEX_API_KEY": "your_key" }
    }
  }
}
```

## Test with MCP Inspector

Both config files read the API key from `.env`.

```bash
# Web UI
npx @modelcontextprotocol/inspector --config mcp-inspector.local.json

# CLI
npx @modelcontextprotocol/inspector --cli --config mcp-inspector.local.json --server holodex \
  --method tools/list
npx @modelcontextprotocol/inspector --cli --config mcp-inspector.local.json --server holodex \
  --method tools/call --tool-name get-live-and-upcoming --tool-arg org=Hololive
```

Add `--protocol-era modern` or `--protocol-era legacy` to pick the protocol generation the Inspector speaks.

## Quickstart (Docker)

```bash
# Build
docker build -t holodex-mcp:0.2.0 .

# Run (-i keeps stdin open, which the stdio transport needs)
docker run --rm -i --env-file .env holodex-mcp:0.2.0

# With MCP Inspector
npx @modelcontextprotocol/inspector --config mcp-inspector.docker.json
```

## Tools & Inputs

See `src/index.ts` for the Zod schemas; every parameter carries a description that is sent to the client. The tools aim to be agent-friendly and close to the [Holodex v2 API](https://docs.holodex.net/).

## Notes

- Uses stdio transport.
- Invalid arguments and upstream failures are returned as tool errors (`isError: true`), so the model can read them and retry. Upstream failures are JSON objects with `error`, `message`, `retryable` and, when useful, `next_steps`.
- `HOLODEX_API_BASE` optionally overrides the API base URL.

## License

This application is licensed under the MIT License. See the [LICENSE](LICENSE) file for more details.
