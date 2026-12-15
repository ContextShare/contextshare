#!/usr/bin/env bash
# Browser checks for the web UI against the throwaway test stack
# (deploy/docker/docker-compose.test.yml), using the Playwright Docker image.
#
#   docker compose -f deploy/docker/docker-compose.test.yml up -d --build
#   PCP_UI_OUT=/tmp/pcp-ui PCP_PLAYWRIGHT_MODULES=<dir-or-volume> deploy/docker/test-ui-browser.sh
#
# It seeds two signed-in users straight into the test database (an admin and
# a plain member; random cookie values, only their SHA-256 is stored, exactly
# like a Casdoor login), a topic, three sessions and a project, then runs
# deploy/docker/test-ui-browser.mjs inside the app container's network
# namespace so the browser talks to http://localhost:3000 (a secure context,
# which `__Host-` cookies need). Nothing is published beyond the stack's own
# loopback port. Screenshots go to $PCP_UI_OUT.
#
# PCP_PLAYWRIGHT_MODULES is a Docker volume or host directory containing
# node_modules/playwright-core at the image's version, e.g. created once with
#   docker run --rm -v pcp-pw:/pw -w /pw <image> sh -c 'npm init -y && npm i playwright-core@1.58.2'
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
PROJECT=${PCP_TEST_PROJECT:-pcp-test}
APP="${PROJECT}-app-1"
DB="${PROJECT}-db-1"
OUT=${PCP_UI_OUT:?set PCP_UI_OUT to a directory for screenshots}
PW_IMAGE=${PCP_PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v1.58.2-noble}
PW_MODULES=${PCP_PLAYWRIGHT_MODULES:?set PCP_PLAYWRIGHT_MODULES (see header)}
mkdir -p "$OUT"

rand() { head -c 32 /dev/urandom | base64 | tr -d '/+=\n' | cut -c1-43; }
sha() { printf %s "$1" | sha256sum | cut -d' ' -f1; }
ADMIN_SESSION=$(rand); ADMIN_CSRF=$(rand); MEMBER_SESSION=$(rand); MEMBER_CSRF=$(rand)

psql_test() { docker exec -i "$DB" psql -v ON_ERROR_STOP=1 -q -U pcp -d pcp "$@"; }
# The app creates its schema on the first setup probe; make sure it exists.
timeout 30 curl -fsS "http://127.0.0.1:${PCP_TEST_PORT:-3100}/api/v1/setup/status" >/dev/null
source deploy/docker/seed-ui.sh

docker run --rm --network "container:${APP}" --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -e PCP_UI_BASE=http://localhost:3000 \
  -e PCP_UI_ADMIN_SESSION="$ADMIN_SESSION" -e PCP_UI_ADMIN_CSRF="$ADMIN_CSRF" \
  -e PCP_UI_MEMBER_SESSION="$MEMBER_SESSION" -e PCP_UI_MEMBER_CSRF="$MEMBER_CSRF" \
  -v "$PW_MODULES:/pw:ro" -e NODE_PATH=/pw/node_modules \
  -v "$PWD/deploy/docker/test-ui-browser.mjs:/checks/test-ui-browser.mjs:ro" -v "$OUT:/out" \
  "$PW_IMAGE" node /checks/test-ui-browser.mjs
