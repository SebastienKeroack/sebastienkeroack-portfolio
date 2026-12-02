#!/bin/bash
# Native gap: Bun and Docker lack a single entrypoint for portfolio image builds and Infra refresh checks.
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

if [ "$ACTION" = "docker" ] || [ "$ACTION" = "kubernetes" ]; then
  cd "$PROJECT_ROOT"
  if [ ! -f .env ]; then
    cp .env.example .env
  fi
fi

case "$ACTION" in
  docker)
    IFS= read -r PROJECT_VERSION < version.txt
    PROJECT_VERSION="$PROJECT_VERSION" docker compose --env-file .env -f ci/docker-compose.yaml up --build
    ;;
  kubernetes)
    source .envrc
    mkdir -p build/manifests
    for service in backend frontend; do
      envsubst < "ci/kubernetes/$service.yaml" > "build/manifests/$service.yaml"
    done

    nerdctl -n=k8s.io build --platform "$ARCH" \
      --target runtime-php -t "sebastienkeroack-portfolio-backend:$PROJECT_VERSION" \
      -f ci/Dockerfile .
    nerdctl -n=k8s.io build --platform "$ARCH" \
      --build-arg "RUN_LINT=${BUILD_RUN_LINT:-true}" \
      --build-arg "RUN_TESTS=${BUILD_RUN_TESTS:-true}" \
      --build-arg "RECAPTCHA_SITE_KEY=${RECAPTCHA_SITE_KEY:-}" \
      --target runtime-envoy -t "sebastienkeroack-portfolio-frontend:$PROJECT_VERSION" \
      -f ci/Dockerfile .
    ;;
  *)
    echo "Usage: $0 {refresh [--check]|docker|kubernetes}"
    ;;
esac
