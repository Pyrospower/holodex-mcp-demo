# ----- Build Stage -----
FROM node:lts-alpine AS builder
WORKDIR /app

COPY package*.json tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app

ENV NODE_ENV=production \ 
    HOLODEX_API_BASE=https://holodex.net/api/v2

COPY --from=builder --chown=nonroot:nonroot /app/dist ./dist
COPY --from=builder --chown=nonroot:nonroot /app/node_modules ./node_modules
USER nonroot

ENTRYPOINT ["node", "dist/index.js"]
