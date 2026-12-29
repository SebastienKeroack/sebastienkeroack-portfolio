# My portfolio

This repository builds the multilingual portfolio served by the Sites platform on Kubernetes.

The website features dynamic content localization, enabling seamless transitions between multiple languages, such as English and French. Its modular and scalable architecture ensures easy maintenance and extensibility. The development stack includes HTML and CSS for visual rendering, TypeScript for client-side interactions and the build toolchain, and PHP for server-side logic.

Key features include dynamic language loading, adaptive theme integration (light/dark mode), social media meta tag optimization, secure forms with Google Cloud reCAPTCHA Enterprise, and a structured architecture for efficiently managing both static and dynamic content.

It is accessible at [sebastienkeroack.com](https://sebastienkeroack.com).

## Table of Contents

- [Features](#features)
- [Run locally](#run-locally)
- [CI and image builds](#ci-and-image-builds)
- [License](#license)

## Features

- Multilingual support with dynamic language switching (e.g., English, French)
- Theme integration based on system preferences (light/dark mode)
- Social media meta tag support for enhanced sharing
- Modular and scalable architecture
- Backend: PHP; Frontend: CSS, HTML/SHTML, and TypeScript
- Google Cloud reCAPTCHA Enterprise integration for the contact form to enhance security

## Run locally

Copy `.env.example` to `.env` for public settings and `.secret.example` to `.secret` (`chmod 600 .secret`) for backend secrets if absent, then start the full stack with Docker Compose and open [localhost:8080](http://localhost:8080):

```sh
[ -f .env ] || cp .env.example .env
[ -f .secret ] || (umask 077 && cp .secret.example .secret && chmod 600 .secret)
docker compose --env-file .env -f ci/docker-compose.yaml up --build
```

With [direnv](https://direnv.net/) allowed on `.envrc`, Infra's `use keroack` exports `PROJECT_VERSION` from `version.txt`. Without direnv, pass `PROJECT_VERSION="$(cat version.txt)"` or let Compose fall back to `local`.

Compose starts Lighttpd (`runtime-frontend`) and a shell-free PHP-FPM image (`runtime-backend`), loading `.secret` only into the `backend` service so the `frontend` container never sees backend credentials. Public settings (`.env`) configure Google Cloud reCAPTCHA Enterprise (`RECAPTCHA_PROJECT_ID`, `RECAPTCHA_SITE_KEY`, `RECAPTCHA_ALLOWED_HOSTNAMES`) and `donotreply@sebastienkeroack.com` via Forward Email SMTPS; populate `RECAPTCHA_API_KEY` and `SMTP_PASSWORD` in `.secret` (or set `RECAPTCHA_API_KEY_FILE` and `SMTP_PASSWORD_FILE` to mounted secret files in Kubernetes pods, which take precedence and fail closed when unreadable or empty). The frontend (`runtime-frontend`) serves the public site key at `/contact-config.json` from `/etc/portfolio/runtime/contact.json`, allowing Kubernetes pods to mount a ConfigMap at `/etc/portfolio/runtime` without rebuilding the image; Compose writes `.env`’s `RECAPTCHA_SITE_KEY` into that default file at build time.

Sites platform deploys the dual-architecture `runtime-frontend` and `runtime-backend` images as non-root Lighttpd (port 8080) and PHP-FPM (port 9000) containers. The frontend image ships Lighttpd and its shared libraries from the pinned Debian snapshot, serves `/healthz` for HTTP probes, and serves build-time pre-compressed Brotli and gzip versions of text assets. HTML uses `Cache-Control: no-transform` to prevent Cloudflare from injecting Web Analytics before a visitor opts in. The portfolio loads Cloudflare Web Analytics after consent.

`runtime-frontend` and `runtime-backend` build the site directly on the builder's architecture with Bun's native TypeScript, JavaScript, and CSS bundler without installing Bun development dependencies or running the parallel `ci` check stages; `docker buildx bake frontend backend` builds the runtime targets independently of `ci`. CI builds run `check-html`, `lint-ts`, `lint-style`, `lint-fmt`, `test-bun`, and `check-php` in parallel with stage-mounted dependencies (read-only Bun mounts and an ephemeral Composer vendor overlay) and reuse the Bun, Composer, and tool layers when only application sources change.

To initialize Infra tooling and install the pinned pre-commit hooks:

```sh
git submodule update --init --recursive
bash setup.sh development
```

Use `bash setup.sh refresh` after editing `.keroack/agents.md` or bumping `third_party/keroack/infra` to regenerate Infra-owned files.

To run all linters, Bun and PHP tests, site build, and offline Nu HTML validation in the exact pinned container toolchain:

```sh
docker buildx bake --set '*.output=type=cacheonly' ci
```

To run the checks directly on the host, install Bun, PHP, Composer, and Java 17 or newer, then run `bun ci --ignore-scripts`, `bun run lint:all` (including `bun run lint:typecheck`), `bun run test:all` (or `bun run test:coverage` for text and LCOV reports), `bun run build`, and `bun run lint:html-validator`. Run `bun run bench` to benchmark the bundler, CSS obfuscator, and version helpers. Set `PORTFOLIO_FRONTEND_IMAGE` and `PORTFOLIO_BACKEND_IMAGE` to the local image tags and `PORTFOLIO_FRONTEND_URL` to the running origin to include image size, OPcache and HTTP checks. Bun reports the release from `version.txt` with the source revision in the build log and asset manifest.

## CI and image builds

The [Quality workflow](.github/workflows/quality.yaml) runs on pushes to `main`, pull requests and manual dispatch. Infra’s pinned Bake action selects `ci` for changes matching `.keroack/ci.json` and verifies the Infra pin without cloning the submodule. On `main`, set the repository variable `KEROACK_ARC_ENABLED=true` to use the `ubuntu-24.04-2c-3g` ARC runner and Harbor layer cache. Public pull requests use `ubuntu-24.04`. After development setup, `git act workflow_dispatch -W .github/workflows/quality.yaml` runs Bake against the local checkout.

The [Build images workflow](.github/workflows/build-image.yaml) runs on ARC after Quality succeeds for this repository’s current `main` commit or on manual dispatch. Infra’s pinned images action builds `runtime-frontend` and `runtime-backend` for `linux/amd64` and `linux/arm64` with Harbor layer caching. It verifies each OCI archive before uploading `frontend.oci.tar`, `backend.oci.tar`, and `images-receipt.json` (or Harbor LAN staging receipts) for the estate publisher. The build uses `SOURCE_DATE_EPOCH=0` and the revision of the latest change to an input declared in `.keroack/images.json`. The receipt identifies the checked-out commit. Dispatch with `verify_reproducibility=true` to compare the index digest against an uncached rebuild. Local act skips this workflow.

For a local export with the pinned Infra CLI, set `BUILDKIT_HOST` to a ready BuildKit endpoint and `BUILDX_BINARY` to the pinned standalone Buildx binary's absolute path ([Infra toolchain pins](third_party/keroack/infra/tools/internal/images/toolchain.json)):

```sh
mkdir -p .cache
image_dir=$(mktemp -d "$PWD/.cache/portfolio-images.XXXXXX")
bash third_party/keroack/infra/tools/cmd/images/build.sh build \
  --repository-root "$PWD" --git-ref refs/heads/main \
  --container-client remote --buildkit-host "$BUILDKIT_HOST" \
  --buildx-binary "$BUILDX_BINARY" --export-directory "$image_dir" \
  --output "$image_dir/images-receipt.json"
```

Pass `--verify-reproducibility` to require a second build without cache and a matching index digest.

## License

This project is licensed under the [Apache License 2.0](LICENSE), allowing for open-source use, modification, and distribution.
