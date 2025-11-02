# holodex-mcp (minimal)

Minimal MCP server for [Holodex](https://holodex.net) exposing 4 tools:

- `holodex.get_live_and_upcoming`
- `holodex.search_videos`
- `holodex.get_channel`
- `holodex.get_collabs_and_clips`

Designed for stdio transport and packaged for Docker.

## Quickstart (Node)

```bash
# 1) install
npm ci

# 2) build
npm run build

# 3) set your API key (https://holodex.net)
export HOLODEX_API_KEY=sk_your_key

# 4) run with MCP Inspector
npx @modelcontextprotocol/inspector node dist/index.js
# or:
npx @modelcontextprotocol/inspector --config mcp-inspector.local.json
```

## Quickstart (Docker)

```bash
# Build
docker build -t holodex-mcp:0.1.0 .

# Run directly (for smoke test)
docker run --rm -e HOLODEX_API_KEY=$HOLODEX_API_KEY holodex-mcp:0.1.0

# With MCP Inspector
npx @modelcontextprotocol/inspector --config mcp-inspector.docker.json
```

## Tools & Inputs

See `src/index.ts` for Zod schemas and comments. The tools aim to be agent-friendly and close to [Holodex v2 API](https://docs.holodex.net/).

## Notes

- Uses stdio transport.
- Returns actionable error objects (`error`, `message`, `retryable`, `next_steps`) on failures.

## License

This application is licensed under the MIT License. See the [LICENSE](LICENSE) file for more details.
