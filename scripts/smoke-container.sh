#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="${ROOT_DIR}/docker-compose.yml"
KNIFELINE_PORT="${1:-18080}"
BASE_URL="http://127.0.0.1:${KNIFELINE_PORT}"
TMP_DIR="$(mktemp -d)"

cleanup() {
  KNIFELINE_PORT="${KNIFELINE_PORT}" docker compose -f "${COMPOSE_FILE}" down --remove-orphans >/dev/null 2>&1 || true
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

echo "Building and starting Knifeline container on port ${KNIFELINE_PORT}..."
KNIFELINE_PORT="${KNIFELINE_PORT}" docker compose -f "${COMPOSE_FILE}" up --build -d

echo "Waiting for ${BASE_URL}/healthz..."
ready=0
for _ in $(seq 1 30); do
  if curl -fsS "${BASE_URL}/healthz" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.5
done

if [[ "${ready}" -ne 1 ]]; then
  echo "FAIL: Container did not become healthy at ${BASE_URL}/healthz" >&2
  KNIFELINE_PORT="${KNIFELINE_PORT}" docker compose -f "${COMPOSE_FILE}" logs || true
  exit 1
fi

# 1. GET /healthz -> 200 ok
health_status="$(curl -sS -o "${TMP_DIR}/health.body" -w '%{http_code}' "${BASE_URL}/healthz")"
health_body="$(tr -d '\r\n' < "${TMP_DIR}/health.body")"
if [[ "${health_status}" != "200" || "${health_body}" != "ok" ]]; then
  echo "FAIL: GET /healthz expected 200 'ok', got ${health_status} '${health_body}'" >&2
  exit 1
fi
echo "PASS: GET /healthz -> 200 ok"

# 2. GET / -> 200, Cache-Control: no-cache, Content-Encoding: gzip
root_status="$(curl -sS -H 'Accept-Encoding: gzip' -D "${TMP_DIR}/root.headers" -o "${TMP_DIR}/index.html.gz" -w '%{http_code}' "${BASE_URL}/")"
if [[ "${root_status}" != "200" ]]; then
  echo "FAIL: GET / expected 200, got ${root_status}" >&2
  exit 1
fi
tr -d '\r' < "${TMP_DIR}/root.headers" > "${TMP_DIR}/root.headers.clean"
if ! grep -iqE '^cache-control:.*no-cache' "${TMP_DIR}/root.headers.clean"; then
  echo "FAIL: GET / missing Cache-Control: no-cache" >&2
  cat "${TMP_DIR}/root.headers.clean" >&2
  exit 1
fi
if ! grep -iqE '^content-encoding:.*gzip' "${TMP_DIR}/root.headers.clean"; then
  echo "FAIL: GET / missing Content-Encoding: gzip" >&2
  cat "${TMP_DIR}/root.headers.clean" >&2
  exit 1
fi
gzip -dc "${TMP_DIR}/index.html.gz" > "${TMP_DIR}/index.html"
echo "PASS: GET / -> 200, Cache-Control: no-cache, Content-Encoding: gzip"

# 3. First hashed /assets/*.js -> 200, Cache-Control: public, immutable
asset_path="$(grep -oE '/assets/[^"'\'' >]+\.js' "${TMP_DIR}/index.html" | head -n 1 || true)"
if [[ -z "${asset_path}" ]]; then
  echo "FAIL: No /assets/*.js reference found in index.html" >&2
  cat "${TMP_DIR}/index.html" >&2
  exit 1
fi
asset_status="$(curl -sS -D "${TMP_DIR}/asset.headers" -o /dev/null -w '%{http_code}' "${BASE_URL}${asset_path}")"
if [[ "${asset_status}" != "200" ]]; then
  echo "FAIL: GET ${asset_path} expected 200, got ${asset_status}" >&2
  exit 1
fi
tr -d '\r' < "${TMP_DIR}/asset.headers" > "${TMP_DIR}/asset.headers.clean"
if ! grep -iqE '^cache-control:.*public,[[:space:]]*immutable' "${TMP_DIR}/asset.headers.clean"; then
  echo "FAIL: GET ${asset_path} missing Cache-Control: public, immutable" >&2
  cat "${TMP_DIR}/asset.headers.clean" >&2
  exit 1
fi
echo "PASS: GET ${asset_path} -> 200, Cache-Control: public, immutable"

# 4. GET /nonexistent-spa-route -> 200 with index.html (<div id="root">)
spa_status="$(curl -sS -o "${TMP_DIR}/spa.html" -w '%{http_code}' "${BASE_URL}/nonexistent-spa-route")"
if [[ "${spa_status}" != "200" ]]; then
  echo "FAIL: GET /nonexistent-spa-route expected 200, got ${spa_status}" >&2
  exit 1
fi
if ! grep -q '<div id="root">' "${TMP_DIR}/spa.html"; then
  echo "FAIL: GET /nonexistent-spa-route did not return index.html (<div id=\"root\">)" >&2
  exit 1
fi
echo "PASS: GET /nonexistent-spa-route -> 200 with index.html"

echo "All container smoke checks passed on port ${KNIFELINE_PORT}."
