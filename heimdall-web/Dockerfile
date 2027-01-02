# =============================================================================
# Heimdall Web Portal — Production Multi-Stage Dockerfile (Vite + Nginx Alpine)
# =============================================================================

# --- Stage 1: Build Static SPA ---
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src

# Build-time Vite env vars (injected via docker compose build args)
ARG VITE_HEIMDALL_API_URL=https://auth.auronforge.ai
ARG VITE_ZITADEL_ISSUER_URL=https://auth.auronforge.ai
ARG VITE_ZITADEL_CLIENT_ID=CHANGE_ME_OIDC_PKCE_CLIENT_ID
ARG VITE_OIDC_REDIRECT_URI=https://auth.auronforge.ai/callback

ENV VITE_HEIMDALL_API_URL=$VITE_HEIMDALL_API_URL
ENV VITE_ZITADEL_ISSUER_URL=$VITE_ZITADEL_ISSUER_URL
ENV VITE_ZITADEL_CLIENT_ID=$VITE_ZITADEL_CLIENT_ID
ENV VITE_OIDC_REDIRECT_URI=$VITE_OIDC_REDIRECT_URI

RUN npm run build

# --- Stage 2: Minimal Static Server (Nginx Alpine) ---
FROM nginx:1.27-alpine AS runner

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:80/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
