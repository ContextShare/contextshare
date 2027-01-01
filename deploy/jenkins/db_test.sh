#!/usr/bin/env bash
# DB-backed Vitest suites (tests/*-db.test.ts) against a throwaway, tmpfs
# PostgreSQL on a private network. Never touches the deployed database.
set -Eeuo pipefail
VERSION=$(tr -d '\r\n' < VERSION)
ID="pcp-dbtest-${BUILD_NUMBER:?Missing Jenkins build}-$$"
DB="$ID-db"
CI_IMAGE="pcp-ci:v$VERSION-jenkins.$BUILD_NUMBER"
cleanup() { docker rm -fv "$DB" >/dev/null 2>&1 || true; docker network rm "$ID" >/dev/null 2>&1 || true; }
trap cleanup EXIT
source deploy/jenkins/test_fixture.sh
start_fixture_database 30
mkdir -p reports
# Vitest can see every host core even with a two-CPU container limit. Avoid
# starting all migration fixtures concurrently against the same test server.
timeout 10m docker run --rm --network "$ID" --memory=2g --cpus=2 -v "$PWD/reports:/reports" \
  -e PCP_TEST_DATABASE_URL="$DATABASE_URL" "$CI_IMAGE" \
  sh -c 'npx vitest run tests/*-db.test.ts --minWorkers=1 --maxWorkers=2 --hookTimeout=30000 --reporter=default --reporter=junit --outputFile=/reports/pcp-db-junit.xml'
