# tpt-cortex container image (TPT Solutions, MIT OR Apache-2.0).
#
# Build from the repository root, because the Rust workspace spans mesh/ and cortex/:
#   wasm-pack build mesh/core --target web --release --out-dir ../pkg --out-name tpt_family_mesh --features wasm
#   docker build -f cortex/addon/Dockerfile -t tpt-cortex .
#
# The web stage needs the prebuilt mesh/pkg (the wasm npm package). Building wasm inside
# this image is not set up yet.
#
# Three stages: build the PWA, build the daemon, then a slim runtime image.

ARG RUST_IMAGE=rust:1-bookworm
ARG NODE_IMAGE=node:22-bookworm-slim
ARG RUNTIME_IMAGE=debian:bookworm-slim

FROM ${NODE_IMAGE} AS web
WORKDIR /src/web
COPY mesh/pkg /src/mesh/pkg
COPY web/package.json web/package-lock.json ./
RUN npm ci --ignore-scripts
COPY web/ ./
RUN npx vite build

FROM ${RUST_IMAGE} AS cortex
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY .cargo ./.cargo
COPY mesh ./mesh
COPY cortex ./cortex
RUN cargo build --release -p tpt-cortex \
 && strip target/release/tpt-cortex

FROM ${RUNTIME_IMAGE}
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data /app/web
COPY --from=cortex /src/target/release/tpt-cortex /usr/local/bin/tpt-cortex
COPY --from=web /src/web/dist /app/web

ENV TPT_PORT=9911 \
    TPT_DB=/data/cortex.sqlite3 \
    TPT_WEB_DIR=/app/web \
    TPT_OPTIONS=/data/options.json

EXPOSE 9911
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/tpt-cortex"]
