#!/bin/bash
# Native gap: Compose does not seed .env or read version.txt, and Git cannot migrate hook frameworks.
# @author
# Sébastien Kéroack <code@sebastienkeroack.com>
# @copyright
# 2026 Sébastien Kéroack. All rights reserved.
# @license
# https://github.com/SebastienKeroack/sebastienkeroack-portfolio/blob/main/LICENSE
# Apache License
# ==============================================================================

set -euo pipefail

PROJECT_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
INFRA_ROOT="$PROJECT_ROOT/third_party/keroack/infra"
INFRA_PACKAGES="$INFRA_ROOT/provision/packages.sh"

ACTION="${1:-help}"
USAGE="Usage: $0 {refresh [--check]|docker|hooks}"
if [ "$ACTION" = "refresh" ]; then
  if [ ! -f "$INFRA_PACKAGES" ]; then
    echo "error: third_party/keroack/infra is not initialized; run: git submodule update --init --recursive" >&2
    exit 1
  fi
  if [ "${2:-}" = "--check" ]; then
    tmp_agents="$(mktemp)"
    trap 'rm -f -- "$tmp_agents"' EXIT
    bash "$INFRA_PACKAGES" project agents --root "$PROJECT_ROOT" > "$tmp_agents"
    if ! cmp -s "$tmp_agents" "$PROJECT_ROOT/AGENTS.md"; then
      echo "error: AGENTS.md differs from the pinned Infra rendering; run: bash setup.sh refresh" >&2
      exit 1
    fi
  elif [ -z "${2:-}" ]; then
    tmp_agents="$(mktemp)"
    trap 'rm -f -- "$tmp_agents"' EXIT
    bash "$INFRA_PACKAGES" project agents --root "$PROJECT_ROOT" > "$tmp_agents"
    mv "$tmp_agents" "$PROJECT_ROOT/AGENTS.md"
  else
    echo "Usage: $0 refresh [--check]" >&2
    exit 1
  fi
  bash "$INFRA_PACKAGES" project map --root "$PROJECT_ROOT"
  bash "$INFRA_PACKAGES" project check-versions --root "$PROJECT_ROOT"
  exit 0
fi

case "$ACTION" in
  docker)
    cd "$PROJECT_ROOT"
    if [ ! -f .env ]; then
      cp .env.example .env
    fi
    IFS= read -r PROJECT_VERSION < version.txt
    PROJECT_VERSION="$PROJECT_VERSION" docker compose --env-file .env -f ci/docker-compose.yaml up --build
    ;;
  hooks)
    if [[ "$(git -C "$PROJECT_ROOT" config --local --get-all core.hooksPath)" == .husky/_ ]]; then
      git -C "$PROJECT_ROOT" config --local --unset core.hooksPath
      trap 'git -C "$PROJECT_ROOT" config --local --get core.hooksPath >/dev/null || git -C "$PROJECT_ROOT" config --local core.hooksPath .husky/_' EXIT
    fi
    uv run --directory "$PROJECT_ROOT" --locked python "$INFRA_ROOT/tools/cmd/project/install-git-hooks.py" "$PROJECT_ROOT" "$INFRA_ROOT"
    trap - EXIT
    ;;
  help|-h|--help)
    echo "$USAGE"
    ;;
  *)
    echo "$USAGE" >&2
    exit 2
    ;;
esac
