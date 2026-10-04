# syntax=docker/dockerfile:1
# docker buildx build --platform linux/amd64,linux/arm64 -t warrendns .

FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev gcc
WORKDIR /src
# deps first so they stay cached
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src web/dist && echo 'fn main() {}' > src/main.rs && cargo build --release && rm -rf src
COPY src ./src
COPY --from=web /web/dist ./web/dist
RUN touch src/main.rs && cargo build --release

FROM alpine:3.22
RUN apk add --no-cache libcap ca-certificates \
 && adduser -D -H -u 10001 warrendns \
 && mkdir /data && chown warrendns:warrendns /data
COPY --from=build /src/target/release/warrendns /usr/local/bin/warrendns
# port 53 without root
RUN setcap 'cap_net_bind_service=+ep' /usr/local/bin/warrendns
USER warrendns
ENV WARREN_DATA_DIR=/data
VOLUME /data
EXPOSE 53/udp 53/tcp 853/tcp 8443/tcp 9153/tcp
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["warrendns", "healthcheck"]
ENTRYPOINT ["warrendns"]
