FROM node:24.24.0-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/package*.json server/
COPY web/package*.json web/
RUN npm ci --prefix server && npm ci --prefix web
COPY server/ server/
COPY web/ web/
RUN npm run build --prefix server && npm run build --prefix web && npm prune --omit=dev --prefix server

FROM node:24.24.0-bookworm-slim
ARG INSTALL_PI=1
ARG INSTALL_CLAUDE=1
ARG PACK_OFFICE=1
ARG PACK_TYPESCRIPT=0
ARG PACK_SCIPY=0
ARG PACK_CHROMIUM=0
ARG PACK_BLENDER=0
RUN set -eux; \
    set -- ca-certificates git openssh-client python3 python3-venv ripgrep jq sqlite3; \
    if [ "$PACK_CHROMIUM" = 1 ]; then set -- "$@" chromium; fi; \
    if [ "$PACK_BLENDER" = 1 ]; then set -- "$@" blender; fi; \
    apt-get update; apt-get install -y --no-install-recommends "$@"; rm -rf /var/lib/apt/lists/*
COPY deploy/container/requirements-*.txt /tmp/requirements/
RUN set -eux; \
    python3 -m venv /opt/python; /opt/python/bin/pip install --no-cache-dir uv==0.10.10; \
    if [ "$PACK_OFFICE" = 1 ]; then /opt/python/bin/pip install --no-cache-dir -r /tmp/requirements/requirements-office.txt; fi; \
    if [ "$PACK_SCIPY" = 1 ]; then /opt/python/bin/pip install --no-cache-dir scipy==1.15.3; fi; \
    if [ "$INSTALL_PI" = 1 ]; then npm install -g @earendil-works/pi-coding-agent@1.10.0; fi; \
    if [ "$INSTALL_CLAUDE" = 1 ]; then npm install -g @anthropic-ai/claude-code@2.1.332; fi; \
    if [ "$PACK_TYPESCRIPT" = 1 ]; then npm install -g typescript@5.9.3 tsx@4.20.6; fi; \
    if [ "$PACK_CHROMIUM" = 1 ]; then npm install -g playwright-core@1.64.1; fi; \
    npm cache clean --force; rm -rf /tmp/requirements
ENV PATH="/opt/python/bin:${PATH}" HOME=/data/home DATA_DIR=/data/state FS_ROOT=/workspace \
    UV_CACHE_DIR=/data/home/.cache/uv BEEZY_PI_ENABLED=${INSTALL_PI} \
    NODE_PATH=/usr/local/lib/node_modules
WORKDIR /app/server
COPY --from=build /app/server/package.json ./package.json
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/extensions ./extensions
COPY --from=build /app/web/dist /app/web/dist
COPY docs/ /app/docs/
RUN install -d -o node -g node /workspace /data /data/home /data/state
USER node
EXPOSE 8787
CMD ["sh", "-ec", "if command -v claude >/dev/null; then export BEEZY_CLAUDE_BINARY=$(command -v claude); fi; exec node dist/index.js"]
