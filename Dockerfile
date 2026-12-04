# Lumen Hypervisor Console: one Node.js process (no runtime npm dependencies) plus the built web app.
# Base image pinned by digest (node:24-slim, read from Docker Hub on 2026-11-29); Dependabot keeps
# it current.
FROM node:25-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370 AS web
WORKDIR /build
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY vite.config.ts tsconfig.json ./
COPY src/shared ./src/shared
COPY web ./web
RUN npx vite build --config vite.config.ts

FROM node:25-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370
ENV NODE_ENV=production \
    LUMEN_LISTEN=0.0.0.0:8080 \
    LUMEN_WEB_DIR=/app/web/dist
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY --from=web /build/web/dist ./web/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "src/server/main.ts"]
