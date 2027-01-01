#!/usr/bin/env bash
# Sourced by the Jenkins suites. Each caller owns its cleanup trap.
fixture_secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

prepare_browser_fixture() {
  PCP_ADMIN_TOKEN=$(fixture_secret)
  PCP_INSTANCE_SECRET=$(fixture_secret)
  export PCP_ADMIN_TOKEN PCP_INSTANCE_SECRET
  docker buildx build --builder pcp-jenkins --load --progress=plain -t "$ID:browser" - <<'DOCKERFILE'
FROM mcr.microsoft.com/playwright:v1.58.2-noble
WORKDIR /checks
RUN npm install --ignore-scripts --no-audit --no-fund playwright-core@1.58.2 postgres@3.4.9
DOCKERFILE
}

wait_for_fixture_database() {
  local db=$1 remaining=$2
  while ((remaining-- > 0)); do
    if docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres -d pcp_test; then return 0; fi
    sleep 1
  done
  echo "Jenkins database setup failed. $db did not become ready within $2 attempts." >&2
  return 1
}

start_fixture_database() {
  local attempts=$1
  shift
  POSTGRES_PASSWORD=$(fixture_secret)
  export POSTGRES_PASSWORD DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$DB:5432/pcp_test"
  docker network create --internal "$ID" >/dev/null
  [[ "$(docker network inspect "$ID" --format '{{.Internal}}')" == true ]]
  docker run -d --name "$DB" --network "$ID" --memory=512m --tmpfs /var/lib/postgresql/data \
    "$@" -e POSTGRES_PASSWORD -e POSTGRES_USER=postgres -e POSTGRES_DB=pcp_test postgres:16-alpine >/dev/null
  wait_for_fixture_database "$DB" "$attempts"
}
