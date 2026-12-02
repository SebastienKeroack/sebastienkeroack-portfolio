Run Bun tests (`bun test`), linters (`bun run lint:all`), and CI Python tests (`python3 -B -m unittest -v ci.test_generate_version ci.test_build_image ci.test_verify_static_image`).

Keep `version.txt` as one strict SemVer 2.0.0 line (`vMAJOR.MINOR.PATCH[-(alpha|beta|rc).N]`); run `bun run build:version` to sync bare SemVer into `package.json`. Run `bash setup.sh refresh` to regenerate `AGENTS.md` from `.keroack/agents.md` and validate the repository map and versions against the pinned Infra.

## Repository map

- `ci/` holds container recipes, Envoy/Lighttpd/PHP/Kubernetes configs, version helper, and static-image verification scripts and tests.
- `core/` holds the Bun build/test toolchain (`core/bun/`), PHP backend (`core/php/`), and multilingual site sources (`core/public_html/`).
- `docs/` holds local development documentation.
- `third_party/keroack/infra/` pins the shared Infra policy and validation engine.
