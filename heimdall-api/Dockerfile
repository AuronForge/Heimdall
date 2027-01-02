# =============================================================================
# Heimdall API — Production Multi-Stage Dockerfile (Node 22 Alpine)
# =============================================================================

# --- Stage 1: Build TypeScript ---
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# --- Stage 2: Production Runtime (Non-Root, Minimal) ---
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4307

# Install only production dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy compiled JS and SQL migrations
COPY --from=builder /app/dist ./dist
COPY migrations ./migrations

# Drop privileges to non-root node user
RUN chown -R node:node /app
USER node

EXPOSE 4307

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=5 \
  CMD wget -qO- http://127.0.0.1:4307/v1/health || exit 1

# Run idempotent SQL migrations automatically on startup, then launch Fastify
CMD ["sh", "-c", "node dist/shared/db/migrate.js && exec node dist/index.js"]
