Run `bash setup.sh development` to provision Infra tools and install Git hooks, and `bash setup.sh refresh` (or `bash setup.sh refresh --check`) to keep Infra-owned files and `AGENTS.md` synchronized with `.keroack/agents.md` and `third_party/keroack/infra`.

Run native checks with Bun (`bun run lint:all` including `bun run lint:typecheck`, `bun run test:all` or `bun run test:coverage`, `bun run bench`, and `bun run build` followed by `bun run lint:html-validator` with Java 17 or newer), or run the parallel containerized CI stages (`check-html`, `lint-ts`, `lint-style`, `lint-fmt`, `test-bun`, `check-php`) with `docker buildx bake --set '*.output=type=cacheonly' ci`.

Start the local stack with `docker compose --env-file .env -f ci/docker-compose.yaml up --build` (copy `.env.example` to `.env` for public config including Google Cloud reCAPTCHA Enterprise `RECAPTCHA_PROJECT_ID` and `RECAPTCHA_SITE_KEY`, and `.secret.example` to `.secret` with `chmod 600 .secret` for backend secrets including `RECAPTCHA_API_KEY` if missing; `runtime-frontend` serves the site key at `/contact-config.json` from `/etc/portfolio/runtime/contact.json`, and PHP also reads mounted Kubernetes/Docker secret files via `RECAPTCHA_API_KEY_FILE` and `SMTP_PASSWORD_FILE`).

## Repository map

- `ci/` holds the multi-stage Dockerfile, Compose configuration, and Lighttpd/PHP runtime configs.
- `core/` holds the Bun TypeScript build/test/bench toolchain (`core/bun/`), PHP backend (`core/php/`), and multilingual site sources (`core/public_html/`).
- `docs/` holds local development documentation.
- `third_party/keroack/infra/` pins the shared Infra policy and validation engine.
