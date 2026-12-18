# syntax=docker/dockerfile:1
# 0X_DENS TruthLab — static web app served by a tiny Node HTTP server.
FROM node:24-alpine AS build
WORKDIR /app
COPY truthlab/package.json truthlab/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY truthlab/ ./
# The sandbox node_modules (host libc) must never survive into the Alpine build stage.
RUN rm -rf /app/node_modules && npm ci --no-audit --no-fund && npm run build

FROM node:24-alpine AS runtime
RUN echo "os-refresh 2026-12-18" && apk upgrade --no-cache
ENV NODE_ENV=production PORT=3000 EXPORT_SOURCE=/app/source
WORKDIR /app
COPY --from=build --chown=node:node /app/dist ./dist
# Runtime entrypoint must sit at /app/server.js (DIST resolves to /app/dist, scripts/zip.mjs is imported).
COPY --from=build --chown=node:node /app/server.js /app/package.json ./
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/server.js /app/package.json /app/package-lock.json /app/README.md /app/index.html /app/vite.config.js ./source/
COPY --from=build --chown=node:node /app/src ./source/src
COPY --from=build --chown=node:node /app/scripts ./source/scripts
COPY --from=build --chown=node:node /app/tests ./source/tests
COPY --from=build --chown=node:node /app/public/models ./source/public/models
COPY --from=build --chown=node:node /app/public/vendor ./source/public/vendor
COPY --from=build --chown=node:node /app/public/samples ./source/public/samples
COPY --from=build --chown=node:node /app/public/favicon.svg ./source/public/favicon.svg
USER node
EXPOSE 3000
CMD ["node", "server.js"]
