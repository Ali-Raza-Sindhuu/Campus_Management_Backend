# Northbridge campus system — MariaDB + API + website in ONE container (docs/06).
# Built by docker-compose.yml in this repo; the website comes from the sibling folder
# ../Campus_Management_Frontend (named build context "frontend").

# ---- 1. Website (React) -------------------------------------------------------
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY --from=frontend package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=frontend . .
# Served by the API on the same address, so the API path is relative.
ENV VITE_API_BASE_URL=/api/v1
RUN rm -f .env .env.* && npm run build

# ---- 2. API packages ----------------------------------------------------------
FROM node:22-bookworm-slim AS api
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- 3. Runtime: Node 22 + MariaDB --------------------------------------------
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends mariadb-server mariadb-client tini ca-certificates \
 && rm -rf /var/lib/apt/lists/* /var/lib/mysql/* \
 && mkdir -p /run/mysqld /data && chown mysql:mysql /run/mysqld
WORKDIR /app
COPY --from=api /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY --from=web /web/dist ./web
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh && chmod +x /usr/local/bin/entrypoint.sh

ENV NODE_ENV=production \
    APP_PORT=8000 \
    SERVE_FRONTEND_DIR=/app/web \
    FRONTEND_ORIGIN=http://localhost:8080 \
    DB_HOST=127.0.0.1 \
    DB_PORT=3306 \
    DB_NAME=northbridge_cms \
    DB_USER=cms \
    DB_PASSWORD=northbridge-docker \
    STORAGE_DIR=/data/storage/private \
    PUBLIC_STORAGE_DIR=/data/storage/public \
    SESSION_COOKIE_SECURE=false \
    SEED_DEMO=true

VOLUME ["/data"]
EXPOSE 8000 3306
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
