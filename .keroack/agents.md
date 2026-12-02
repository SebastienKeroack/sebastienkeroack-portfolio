Run Bun tests (`bun test`), linters (`bun run lint:all`), and CI Python tests (`python3 -B -m unittest -v ci.test_build_image ci.test_verify_static_image`). Run `bun run build` followed by `bun run lint:html-validator` with Java 17 or newer to check the generated HTML offline.

Run `python3 -B -m unittest -v ci.test_git_hooks` with uv to verify hook changes.

Run `bash setup.sh refresh` to regenerate `AGENTS.md` from `.keroack/agents.md` and validate the repository map and versions against the pinned Infra.

## Repository map

- `ci/` holds container recipes, Envoy/Lighttpd/PHP configs, and static-image verification scripts and tests.
- `core/` holds the Bun build/test toolchain (`core/bun/`), PHP backend (`core/php/`), and multilingual site sources (`core/public_html/`).
- `docs/` holds local development documentation.
- `third_party/keroack/infra/` pins the shared Infra policy and validation engine.
