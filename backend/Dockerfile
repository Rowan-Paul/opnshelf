# syntax=docker/dockerfile:1
# Backend (NestJS) for the opnshelf pnpm monorepo.
# Build context is the REPO ROOT: the lockfile and the security overrides live
# there. backend/railway.json points Railway at this file, and the Server
# service must have no root directory (docs/runbooks/backend-image.md).

FROM node:26.15.1-slim AS base
# Prisma's migration engine links against OpenSSL, which the slim image lacks.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---- build: install the locked backend dependencies and compile ----
FROM base AS build
# Node.js 25 and later no longer bundle Corepack.
RUN npm install --global pnpm@11.1.2
# Copy every workspace manifest so --frozen-lockfile matches the committed lockfile,
# then --filter restricts the real install to the backend.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json ./apps/web/
COPY apps/mobile/package.json ./apps/mobile/
COPY packages/api/package.json ./packages/api/
COPY backend/package.json ./backend/
RUN pnpm install --frozen-lockfile --filter "backend..."
COPY backend ./backend
RUN pnpm --filter backend run railway:build

# ---- runtime ----
FROM base AS runtime
ENV NODE_ENV=production
# Dev dependencies stay: the pre-deploy migration needs the Prisma CLI.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/node_modules ./backend/node_modules
COPY --from=build /app/backend/dist ./backend/dist
COPY backend/package.json backend/prisma.config.ts ./backend/
COPY backend/prisma ./backend/prisma
WORKDIR /app/backend
CMD ["node", "dist/src/main.js"]
