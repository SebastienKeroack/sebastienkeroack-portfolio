# My portfolio

This repository builds the multilingual portfolio served by the Sites platform on Kubernetes.

The website features dynamic content localization, enabling seamless transitions between multiple languages, such as English and French. Its modular and scalable architecture ensures easy maintenance and extensibility. The development stack includes HTML and CSS for visual rendering, JavaScript for client-side interactions, and PHP for server-side logic.

Key features include dynamic language loading, adaptive theme integration (light/dark mode), social media meta tag optimization, secure forms with reCAPTCHA v2, and a structured architecture for efficiently managing both static and dynamic content.

It is accessible at [sebastienkeroack.com](https://sebastienkeroack.com).

## Table of Contents

- [Features](#features)
- [Run locally](#run-locally)
  - [Windows](docs/windows/LOCAL-DEVELOPMENT.md)
- [CI and image builds](#ci-and-image-builds)
- [License](#license)

## Features

- Multilingual support with dynamic language switching (e.g., English, French)
- Theme integration based on system preferences (light/dark mode)
- Social media meta tag support for enhanced sharing
- Modular and scalable architecture
- Backend: PHP; Frontend: CSS, HTML/SHTML and JavaScript
- reCAPTCHA v2 integration for the contact form to enhance security

## Run locally

Copy `.env.example` to `.env` if absent, then start the full stack with Docker Compose and open [localhost:8080](http://localhost:8080):

```sh
[ -f .env ] || cp .env.example .env
docker compose --env-file .env -f ci/docker-compose.yaml up --build
```

With [direnv](https://direnv.net/) allowed on `.envrc`, Infra's `use keroack` exports `PROJECT_VERSION` from `version.txt`. Without direnv, pass `PROJECT_VERSION="$(cat version.txt)"` or let Compose fall back to `local`.

Compose starts Lighttpd and a shell-free PHP-FPM image for the full contact form. Run PHP CLI tools in the Dockerfile’s `build` stage. The form defaults to Google's public reCAPTCHA test site key. To use your own key pair, set the public `RECAPTCHA_SITE_KEY` and its corresponding `RECAPTCHA_SECRET_KEY` in the local environment, then rebuild with Compose.

Sites platform deploys the dual-architecture `runtime-static` image as one non-root Lighttpd container on port 8080. The image ships the server and its shared libraries from the pinned Debian snapshot. Its Contact page links to the social profiles in the footer. Both profiles serve `/healthz` for HTTP probes and cache Brotli and gzip versions of static text assets in `/tmp`. HTML uses `Cache-Control: no-transform` to prevent Cloudflare from injecting Web Analytics before a visitor opts in. The portfolio loads the preview’s analytics tag on `dev.sebastienkeroack.com` after consent.

The static image builds the site once on the builder's architecture with Bun's native JavaScript and CSS minifiers. It skips JavaScript development dependency installation. Full builds reuse the Bun and Composer lockfile layers when only application sources change.

To initialize Infra tooling and install the pinned pre-commit hooks:

```sh
git submodule update --init --recursive
bash setup.sh development
```

Use `bash setup.sh refresh` after editing `.keroack/agents.md` or bumping `third_party/keroack/infra` to regenerate Infra-owned files.

To run all linters, Bun and PHP tests, full and static builds, and offline Nu HTML validation in the exact pinned container toolchain:

```sh
docker buildx bake --set '*.output=type=cacheonly' ci
```

To run the checks directly on the host, install Bun, PHP, Composer, and Java 17 or newer, then run `bun ci --ignore-scripts`, `bun run lint:all`, `bun run test:all`, `bun run build`, and `bun run lint:html-validator`. Set `PORTFOLIO_STATIC_IMAGE` and `PORTFOLIO_PHP_IMAGE` to the local image tags and `PORTFOLIO_STATIC_URL` and `PORTFOLIO_FULL_URL` to the running origins to include image size, OPcache and HTTP checks. Bun reports the release from `version.txt` with the source revision in the build log and asset manifest.

## CI and image builds

The [Quality workflow](.github/workflows/quality.yaml) is rendered by `keroack/infra` from `.keroack/ci.json` and `docker-bake.json`. It invokes `keroack/infra/.github/actions/bake` at the pinned Infra commit to run the `ci` target of `ci/Dockerfile` (ESLint, Prettier, PHPCS, Stylelint, Bun and PHP tests, full and static site builds, and offline Nu HTML validation) when matching paths change. On `main`, it drives remote BuildKit on the self-hosted ARC runner set configured in `KEROACK_CI_RUNNERS` or `KEROACK_IMAGE_RUNNERS` with read-only Harbor layer cache reuse from the `static` image target; on pull requests and non-`main` branches, it runs the same Bake target on `ubuntu-24.04`.

The [Build images workflow](.github/workflows/build-image.yaml) is rendered by `keroack/infra`. On the managed runner set named by `KEROACK_IMAGE_RUNNERS`, it invokes `keroack/infra/.github/actions/images` at the pinned Infra commit, reads `.keroack/images.json` and `docker-bake.json`, and builds the dual-architecture `runtime-static` OCI archive (`linux/amd64` and `linux/arm64`) with Harbor layer caching. Before uploading `static.oci.tar` and `images-receipt.json` for the estate publisher, it verifies the archive's complete OCI closure. Dispatch with `verify_reproducibility=true` to compare the index digest against an uncached rebuild. The build uses the timestamp and revision of the latest change to a declared image input; the receipt identifies the checked-out commit.

For a local export with the pinned Infra CLI, set `BUILDKIT_HOST` to a ready BuildKit endpoint and `BUILDX_BINARY` to the pinned standalone Buildx binary's absolute path ([Infra toolchain pins](third_party/keroack/infra/tools/internal/images/toolchain.json)):

```sh
mkdir -p .cache
image_dir=$(mktemp -d "$PWD/.cache/static-image.XXXXXX")
bash third_party/keroack/infra/tools/cmd/images/build.sh build \
  --repository-root "$PWD" --git-ref refs/heads/main \
  --container-client remote --buildkit-host "$BUILDKIT_HOST" \
  --buildx-binary "$BUILDX_BINARY" --export-directory "$image_dir" \
  --output "$image_dir/images-receipt.json"
```

Pass `--verify-reproducibility` to require a second build without cache and a matching index digest.

## License

This project is licensed under the [Apache License 2.0](LICENSE), allowing for open-source use, modification, and distribution.
