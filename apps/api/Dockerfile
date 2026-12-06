# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS build
ARG HTTP_PROXY
ARG HTTPS_PROXY
WORKDIR /src

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/storage/package.json packages/storage/
COPY apps/api/package.json apps/api/
RUN npm ci --workspace @cellar/shared --workspace @atelier/storage --workspace @cellar/api --include-workspace-root

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/storage packages/storage
COPY apps/api apps/api
COPY apps/web/public/help apps/web/public/help
# loadConfig reads the app-entry list (app origins) from here.
COPY deploy/preview-sources.json deploy/preview-sources.json
RUN npm run build -w @cellar/shared && npm run build -w @atelier/storage && npm run build -w @cellar/api && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
ARG HTTP_PROXY
ARG HTTPS_PROXY
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787
WORKDIR /app

COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/packages/shared/dist ./node_modules/@cellar/shared/dist
COPY --from=build /src/packages/shared/package.json ./node_modules/@cellar/shared/package.json
COPY --from=build /src/packages/storage/dist ./node_modules/@atelier/storage/dist
COPY --from=build /src/packages/storage/package.json ./node_modules/@atelier/storage/package.json
COPY --from=build /src/apps/api/dist ./dist
COPY --from=build /src/apps/api/package.json ./package.json
# read_help resolves ../../../web/public/help from dist/connectors → /web.
COPY --from=build /src/apps/web/public/help /web/public/help
COPY --from=build /src/deploy/preview-sources.json /deploy/preview-sources.json

# Playwright only speaks CDP: the browser itself lives in the sandbox image.

USER node
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
