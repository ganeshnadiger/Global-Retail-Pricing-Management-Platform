# syntax=docker/dockerfile:1.7

# ==============================================================================
# Stage 1: Builder - Build React 19 + TypeScript + Tailwind SPA via Vite
# ==============================================================================
FROM node:22-alpine AS builder

WORKDIR /app

# Accept build-time API base URL (defaults to relative /api/v1 proxied by Nginx)
ARG VITE_API_BASE_URL=/api/v1
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then \
        npm ci --no-audit --no-fund; \
    else \
        npm install --no-audit --no-fund; \
    fi

COPY . .
RUN npm run build

# ==============================================================================
# Stage 2: Runtime - Non-root Nginx serving static SPA + /api reverse proxy
# ==============================================================================
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime

# Remove default virtual host config and install SPA + reverse proxy config
USER root
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder --chown=101:101 /app/dist /usr/share/nginx/html
RUN chmod 644 /etc/nginx/conf.d/default.conf
USER 101

EXPOSE 8080

HEALTHCHECK --interval=20s --timeout=4s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/nginx-health >/dev/null 2>&1 || exit 1

CMD ["nginx", "-g", "daemon off;"]
