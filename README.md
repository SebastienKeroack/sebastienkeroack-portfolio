# My portfolio

This repository builds the multilingual portfolio served by the Sites platform on Kubernetes.

The website features dynamic content localization, enabling seamless transitions between multiple languages, such as English and French. Its modular and scalable architecture ensures easy maintenance and extensibility. The development stack includes HTML and CSS for visual rendering, JavaScript for client-side interactions, and PHP for server-side logic.

Key features include dynamic language loading, adaptive theme integration (light/dark mode), social media meta tag optimization, secure forms with reCAPTCHA v2, and a structured architecture for efficiently managing both static and dynamic content.

It is accessible at [sebastienkeroack.com](https://sebastienkeroack.com).

## Table of Contents

- [Run locally](#run-locally)
  - [Windows](https://github.com/SebastienKeroack/sebastienkeroack-portfolio/blob/main/docs/windows/LOCAL-DEVELOPMENT.md 'Installation on Windows for local development')
- [Features](#Features)
- [Build and verify a static image archive](#build-and-verify-a-static-image-archive)
- [License](#License)

## Features

- Multilingual support with dynamic language switching (e.g., English, French)
- Theme integration based on system preferences (light/dark mode)
- Social media meta tag support for enhanced sharing
- Modular and scalable architecture
- Backend: PHP; Frontend: CSS, HTML/SHTML and JavaScript
- reCAPTCHA v2 integration for the contact form to enhance security

## Run locally

Run `bash setup.sh docker` and open [localhost:8080](http://localhost:8080).
Compose starts the full profile with Envoy, a loopback Lighttpd origin, and PHP-FPM. The form defaults to Google's public reCAPTCHA test site key. To use your own key pair, set the public `RECAPTCHA_SITE_KEY` and its corresponding `RECAPTCHA_SECRET_KEY` in the local environment, then rebuild with Compose.

Sites platform deploys the dual-architecture `runtime-static` image as one non-root container on port 8080. Its Contact page links to the social profiles in the footer. The `full` build profile includes the contact form and its PHP endpoint.

The static image builds the site once on the builder's architecture with Bun's native JavaScript and CSS minifiers. It skips JavaScript development dependency installation. Full builds reuse the Bun and Composer lockfile layers when only application sources change.

Use `bun ci --ignore-scripts` and Java 17 or newer to run `bun run build` followed by `bun run lint:html-validator`. The checker reads the generated HTML offline. Bun reports the release from `version.txt` with the source revision in the build log and asset manifest.

With [uv](https://docs.astral.sh/uv/) installed, run `git submodule update --init --recursive` and `bash setup.sh hooks` to install the pinned Infra Git hooks.

## Build and verify a static image archive

The pinned Infra producer builds from the committed paths in `.keroack/images.json`.
For a local export, set `BUILDKIT_HOST` to a ready BuildKit endpoint and
`BUILDX_BINARY` to the absolute path of the pinned standalone Buildx binary.
[Infra toolchain pins](third_party/keroack/infra/tools/internal/images/toolchain.json)

```sh
mkdir -p .cache
image_dir=$(mktemp -d "$PWD/.cache/static-image.XXXXXX")
bash third_party/keroack/infra/tools/cmd/images/build.sh build \
  --repository-root "$PWD" --git-ref refs/heads/main \
  --container-client remote --buildkit-host "$BUILDKIT_HOST" \
  --buildx-binary "$BUILDX_BINARY" --export-directory "$image_dir" \
  --output "$image_dir/images-receipt.json"
```

Pass `--verify-reproducibility` to require a second build without cache and a
matching index digest.

The static Bake target exports one OCI image index for `linux/amd64` and
`linux/arm64`. Routine runs perform one build (using explicit registry layer
cache when configured), verify the full OCI archive closure (`oci-layout`,
`index.json`, parent index, both child manifests, configs, and all layer
blobs), write `images-receipt.json`, and upload both `static.oci.tar` and
`images-receipt.json`. Dispatching the workflow with
`verify_reproducibility=true` runs an additional uncached rebuild and requires
matching index digests. The build uses the timestamp and revision of the latest
commit that changed a declared image input. The receipt identifies the checked-out commit.
To replay the hosted workflow step locally with synthetic
archives and no real build, run `python3 -B -m unittest -v ci.test_build_image`
with yq and the workflow's shell tools on `PATH`.

On Linux, run as an unprivileged user with Python 3.11 or later, Skopeo with
digest-preserving `copy --all` support, and umoci with rootless unpack support on
`PATH`. Supply a local containers/image policy that permits Skopeo's copy and
use the index digest recorded by the build.

```sh
python3 ci/verify_static_image.py /path/to/static.oci.tar \
  --expected-index-digest "$index_digest" \
  --policy /etc/containers/policy.json
```

The offline check verifies the index and each child before checking the
effective filesystem, static pages, referenced assets, Envoy and Lighttpd configuration, and
absence of PHP. It reports the archive SHA-256, the index digest, and the
manifest and verified file hashes for each platform. Earlier single-manifest
amd64 archives use `--expected-manifest-digest` and retain their original JSON
format. These checks support uncompressed and gzip-compressed OCI layers. Run
the fixtures with `python3 -B -m unittest -v ci.test_verify_static_image`.

## License

This project is licensed under the [Apache License 2.0](LICENSE), allowing for open-source use, modification, and distribution.
