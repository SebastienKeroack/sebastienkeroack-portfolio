#!/bin/bash
# Native gap: Compose does not seed a missing .env file or read the release from version.txt.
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
INFRA_PACKAGES="$PROJECT_ROOT/third_party/keroack/infra/provision/packages.sh"

ACTION="${1:-help}"
USAGE="Usage: $0 {refresh [--check]|docker}"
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
  help|-h|--help)
    echo "$USAGE"
    ;;
  *)
    echo "$USAGE" >&2
    exit 2
    ;;
esac
