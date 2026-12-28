# KoalaShelf web: static SPA served by Caddy, which also proxies Audiobookshelf
# so app and API share one origin (no CORS, refresh token stays in an httpOnly cookie).
# Build from the repo root:  docker build -f apps/web/Dockerfile -t koalashelf-web .
#
# Base images are pinned by digest (Dependabot keeps them current). The build stage runs on
# the build machine's own platform: its output is plain static files, the same for every
# architecture, so multi-arch images only differ in the small Caddy stage.

FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS build
WORKDIR /repo
RUN npm i -g pnpm@12.11.2
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/abs-client/package.json packages/abs-client/
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile --filter @koalashelf/web... \
 && pnpm --filter @koalashelf/web build

FROM caddy:2.11-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
ARG VERSION=dev
LABEL org.opencontainers.image.title="KoalaShelf" \
      org.opencontainers.image.description="Fast, private, self-hostable client for Audiobookshelf (web app / PWA)" \
      org.opencontainers.image.source="https://github.com/Shik3i/KoalaShelf" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="$VERSION"
# Runs as an unprivileged user (uid/gid 10001, for tmpfs ownership). Port 8080 needs no capability, so the one Caddy's binary
# carries is dropped (it would also stop the container under no-new-privileges).
# Alpine packages also get their pending security fixes at build time.
RUN apk upgrade --no-cache \
 && apk add --no-cache libcap nodejs \
 && setcap -r /usr/bin/caddy \
 && apk del libcap \
 && addgroup -S -g 10001 koalashelf && adduser -S -u 10001 -G koalashelf -H koalashelf \
 && chown -R koalashelf:koalashelf /config /data
COPY apps/web/docker/Caddyfile /etc/caddy/Caddyfile
COPY apps/web/docker/proxy.mjs /etc/caddy/proxy.mjs
COPY apps/web/docker/entrypoint.sh /etc/caddy/entrypoint.sh
RUN sed -i 's/\r$//' /etc/caddy/entrypoint.sh && chmod +x /etc/caddy/entrypoint.sh
COPY --from=build /repo/apps/web/build /srv
USER koalashelf
# ABS_URL: where Caddy reaches Audiobookshelf. ABS_PUBLIC_URL: the address users know it by
# (prefilled in the sign-in form); signing in to that address goes through this proxy.
# ABS_ENABLE_DYNAMIC_PROXY: set to "false" to disable /_abs/* multi-server proxying.
# ABS_PROXY_ALLOWED_ORIGINS: comma-separated origins allowed through /_abs/* (fail-closed if empty).
# ABS_ALLOW_PRIVATE_PROXY: set to "true" only on trusted LANs to let /_abs/* reach private IPs.
ENV ABS_URL=http://audiobookshelf:80     ABS_PUBLIC_URL=""     ABS_ENABLE_DYNAMIC_PROXY="true"     ABS_PROXY_ALLOWED_ORIGINS=""     ABS_ALLOW_PRIVATE_PROXY="false"
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/manifest.webmanifest >/dev/null && wget -qO- http://127.0.0.1:8081/_health >/dev/null || exit 1
CMD ["/etc/caddy/entrypoint.sh"]
