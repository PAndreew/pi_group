# Beezy sandbox image (P10): Node 22 + pi CLI + common tools, non-root, no secrets.
FROM node:22-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git python3 python3-pip ripgrep jq curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# pi CLI (same major line the server runs); override PI_VERSION to pin.
ARG PI_VERSION=latest
RUN npm install -g @earendil-works/pi-coding-agent@${PI_VERSION} \
 && npm cache clean --force

RUN useradd -m -u 1000 agent
WORKDIR /work
USER 1000:1000

# The container only ever sees the task folder (/work) and a short-lived gateway run token.
ENTRYPOINT []
CMD ["pi", "--mode", "rpc"]
