# syntax=docker/dockerfile:1

# Node 22 is required: the server uses the built-in `node:sqlite` module.
ARG NODE_VERSION=22

# ---- Build stage: install all deps and build the Vite frontend ----
FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# ---- Production deps only ----
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---- Runtime image ----
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
WORKDIR /app

# ffmpeg/ffprobe make video thumbnails and read prompts embedded in videos.
# Build with --build-arg INSTALL_FFMPEG=false for a smaller image; videos still
# list and play, using the browser's first frame as the thumbnail.
ARG INSTALL_FFMPEG=true
RUN if [ "$INSTALL_FFMPEG" = "true" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends ffmpeg \
      && rm -rf /var/lib/apt/lists/*; \
    fi

ENV NODE_ENV=production \
    SERVER_PORT=8008 \
    COMFY_OUTPUT_DIR=/comfy/output \
    COMFY_INPUT_DIR=/comfy/input \
    DATA_DIR=/data \
    COMFY_API_URL=http://host.docker.internal:8188

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY src/server ./src/server
COPY scripts/start-production.mjs ./scripts/start-production.mjs

RUN mkdir -p /data /comfy/output /comfy/input && chown -R node:node /data

USER node
EXPOSE 8008
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.SERVER_PORT||8008)+'/api/workflows').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "scripts/start-production.mjs"]
