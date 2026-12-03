Run `bash setup.sh development` to provision Infra tools and install Git hooks, and `bash setup.sh refresh` (or `bash setup.sh refresh --check`) to keep Infra-owned files and `AGENTS.md` synchronized with `.keroack/agents.md` and `third_party/keroack/infra`.

Run native checks with Bun (`bun run lint:all`, `bun run test:all`, and `bun run build` followed by `bun run lint:html-validator` with Java 17 or newer), or run the complete containerized CI stage with `docker buildx bake --set '*.output=type=cacheonly' ci`.

Start the local full stack with `docker compose --env-file .env -f ci/docker-compose.yaml up --build` (copy `.env.example` to `.env` first if missing).

## Repository map

- `ci/` holds the multi-stage Dockerfile, Compose configuration, and Envoy/Lighttpd/PHP runtime configs.
- `core/` holds the Bun build/test toolchain (`core/bun/`), PHP backend (`core/php/`), and multilingual site sources (`core/public_html/`).
- `docs/` holds local development documentation.
- `third_party/keroack/infra/` pins the shared Infra policy and validation engine.
