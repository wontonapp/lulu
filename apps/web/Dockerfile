# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS build
WORKDIR /src

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/web/index.html apps/web/
RUN npm ci --workspace @cellar/web --workspace @cellar/shared --include-workspace-root

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
COPY deploy/preview-sources.json deploy/preview-sources.json
COPY deploy/claude deploy/claude
RUN npm run build -w @cellar/shared && npm run build -w @cellar/web

FROM caddy:2.10-alpine AS runtime
COPY --from=build /src/apps/web/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
EXPOSE 8080
