#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUT_PATH="${1:-${ROOT_DIR}/omisepay-deploy.tar.gz}"
if [[ "${OUTPUT_PATH}" != /* ]]; then
  OUTPUT_PATH="${PWD}/${OUTPUT_PATH}"
fi
mkdir -p "$(dirname "${OUTPUT_PATH}")"

PACKAGE_FILES=(
  .dockerignore
  .env.example
  Dockerfile
  LICENSE
  README.md
  DEPLOY.md
  docker-compose.yml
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

tar -czf "${OUTPUT_PATH}" -C "${ROOT_DIR}" "${PACKAGE_FILES[@]}"

if tar -tzf "${OUTPUT_PATH}" | grep -Eq '(^|/)\.env$|(^|/)(certs|ssl|node_modules|dist)(/|$)'; then
  printf 'Package contains an excluded path. Remove the archive and fix the allowlist.\n' >&2
  exit 1
fi

printf 'Created %s\n' "${OUTPUT_PATH}"
