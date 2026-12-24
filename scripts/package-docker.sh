#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUT_PATH="${1:-${ROOT_DIR}/omisepay-deploy.tar.gz}"
if [[ "${OUTPUT_PATH}" != /* ]]; then
  OUTPUT_PATH="${PWD}/${OUTPUT_PATH}"
fi
mkdir -p "$(dirname "${OUTPUT_PATH}")"
TEMP_PATH="$(mktemp "$(dirname "${OUTPUT_PATH}")/.omisepay-deploy.XXXXXX.tar.gz")"
trap 'rm -f "${TEMP_PATH}"' EXIT

PACKAGE_FILES=(
  .dockerignore
  .env.example
  Dockerfile
  LICENSE
  README.md
  DEPLOY.md
  DEPLOY-TRAEFIK.md
  docker-compose.yml
  docker-compose.traefik.yml
  docker-compose.traefik-acme.yml
  nginx.conf
  package.json
  package-lock.json
  tsconfig.json
  waku.config.ts
  public
  src
  scripts/package-docker.sh
)

for package_path in "${PACKAGE_FILES[@]}"; do
  if [[ ! -e "${ROOT_DIR}/${package_path}" ]]; then
    printf 'Missing required package path: %s\n' "${package_path}" >&2
    exit 1
  fi
done

tar -czf "${TEMP_PATH}" -C "${ROOT_DIR}" "${PACKAGE_FILES[@]}"

if tar -tzf "${TEMP_PATH}" | grep -Eq '(^|/)\.env$|(^|/)(certs|ssl|node_modules|dist)(/|$)'; then
  printf 'Package contains an excluded path. Remove the archive and fix the allowlist.\n' >&2
  exit 1
fi

mv -f "${TEMP_PATH}" "${OUTPUT_PATH}"
printf 'Created %s\n' "${OUTPUT_PATH}"
