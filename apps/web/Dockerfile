# syntax=docker/dockerfile:1
# Frontend (TanStack Start + Nitro node-server) for the opnshelf pnpm monorepo.
# Build context is the REPO ROOT — on Railway set RAILWAY_DOCKERFILE_PATH=apps/web/Dockerfile.

FROM node:26.15.1-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ENV PNPM_HOME="/pnpm" PATH="/pnpm:$PATH"
# Node.js 25 and later no longer bundle Corepack.
RUN npm install --global pnpm@11.1.2
WORKDIR /app

# ---- deps: install only the web app's workspace closure ----
FROM base AS deps
# Copy every workspace manifest so --frozen-lockfile matches the committed lockfile,
# then --filter restricts the real install to web + its deps. This skips the heavy
# native deps in backend (prisma/canvas) and mobile (expo/react-native) entirely.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json ./apps/web/
COPY apps/mobile/package.json ./apps/mobile/
COPY packages/api/package.json ./packages/api/
COPY backend/package.json ./backend/
RUN pnpm install --frozen-lockfile --filter "@opnshelf/web..."

# ---- build: bake VITE_* public vars and emit .output ----
FROM deps AS build
# Vite inlines VITE_* at build time, so these must be present as env during `vite build`.
# Railway passes service variables to Docker builds as build args; we re-export them as ENV.
ARG VITE_API_URL
ARG VITE_SITE_URL
ARG VITE_PDS_HANDLE_DOMAIN
ARG VITE_TURNSTILE_SITE_KEY
ARG VITE_POSTHOG_KEY
ENV VITE_API_URL=$VITE_API_URL \
    VITE_SITE_URL=$VITE_SITE_URL \
    VITE_PDS_HANDLE_DOMAIN=$VITE_PDS_HANDLE_DOMAIN \
    VITE_TURNSTILE_SITE_KEY=$VITE_TURNSTILE_SITE_KEY \
    VITE_POSTHOG_KEY=$VITE_POSTHOG_KEY
COPY packages/api ./packages/api
COPY apps/web ./apps/web
# Build credentials for PostHog source maps; ARGs are not baked into runtime ENV.
ARG POSTHOG_CLI_API_KEY
ARG POSTHOG_CLI_PROJECT_ID
ARG POSTHOG_CLI_HOST=https://eu.posthog.com
ARG RAILWAY_GIT_COMMIT_SHA
# Fail before the build when Railway's copy of the upload key is stale
# (docs/runbooks/credential-rotation.md). Prints a status, never the value.
# SKIP_RELEASE_PREFLIGHT is only set by scripts/web-image-gate.sh, which needs a
# fake key to reach the uploader; Railway never sets it.
ARG SKIP_RELEASE_PREFLIGHT
COPY scripts/release-preflight.mjs ./scripts/
RUN if [ "$SKIP_RELEASE_PREFLIGHT" = "1" ]; then echo "Release preflight skipped (web-image gate)."; \
	else node scripts/release-preflight.mjs POSTHOG_CLI_API_KEY; fi
RUN pnpm --filter @opnshelf/web build

# ---- runtime: self-contained Nitro node-server ----
# The node-server preset traces its own node_modules into .output, so the runtime
# image needs Node, the build output, and the image renderer's font.
FROM node:26.15.1-slim AS runtime
# Font used by the server-rendered Open Graph PNGs.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
# The app's own font for the Year in Review images. The Mobile App keeps the TTFs,
# which the image renderer needs; it cannot read the Web App's WOFF2 files.
COPY apps/mobile/assets/fonts/TimelessSans-Regular.ttf apps/mobile/assets/fonts/TimelessSans-Bold.ttf /usr/share/fonts/truetype/timeless-sans/
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/web/.output ./.output
EXPOSE 3000
# Railway also injects service variables at runtime. Remove the upload key
# before starting the SSR process.
CMD ["env", "-u", "POSTHOG_CLI_API_KEY", "node", ".output/server/index.mjs"]
