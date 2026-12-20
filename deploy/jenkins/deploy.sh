#!/usr/bin/env bash
set -Eeuo pipefail
ENV_FILE=${1:?Private prepared env path required}
COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.yml -f deploy/compose.components.yml -f deploy/jenkins/compose.override.yml)
# Use the optional local GPU only when the operator has enabled it.
if [[ ${PCP_SEARCH_GPU:-0} == 1 ]]; then COMPOSE+=(-f deploy/search-gpu.compose.yml); fi
# Check the effective runtime settings, including worker environment overrides.
# Only the project and bind paths leave the parser. Pin them before any up.
STORAGE=$(timeout 30s "${COMPOSE[@]}" --profile broker config --format json 2>/dev/null |
  python3 deploy/jenkins/resolve_storage.py)
mapfile -t BINDINGS <<<"$STORAGE"
[[ ${#BINDINGS[@]} == 8 ]]
export COMPOSE_PROJECT_NAME="${BINDINGS[0]}"
export PCP_POSTGRES_DATA_DIR="${BINDINGS[1]}"
export PCP_BROKER_SECRETS_DIR="${BINDINGS[2]}"
export PCP_BLOB_HOST_DIR="${BINDINGS[3]}"
export PCP_ADAPTER_CONFIG_HOST_DIR="${BINDINGS[4]}"
export PCP_TASK_ASSET_HOST_DIR="${BINDINGS[5]}"
export PCP_SEARCH_DATA_DIR="${BINDINGS[6]}"
export PCP_SEARCH_MODEL_DIR="${BINDINGS[7]}"
timeout 2m bash deploy/jenkins/check_storage.sh
timeout 4m "${COMPOSE[@]}" up -d --no-build --wait --wait-timeout 180 db
timeout 5m "${COMPOSE[@]}" up -d --no-build --wait --wait-timeout 180 app notification-worker
timeout 8m "${COMPOSE[@]}" up -d --no-build --wait --wait-timeout 300 search-indexer
APP_ID=$("${COMPOSE[@]}" ps -q app)
timeout 2m bash deploy/jenkins/check_storage.sh --require-task-bind
timeout 30s docker exec "$APP_ID" node deploy/jenkins/verify_runtime.js
# The PCP broker runs when its private secrets directory exists (broker.token,
# openclaw-gateway.token). Without it the AstrBot path stays closed.
if [[ -n "$PCP_BROKER_SECRETS_DIR" && -d "$PCP_BROKER_SECRETS_DIR" ]]; then
  timeout 3m "${COMPOSE[@]}" --profile broker up -d --no-build --wait --wait-timeout 120 broker
  echo 'Broker verified: PCP.Jenkins/broker — loopback broker healthy.'
else
  echo "Broker skipped: PCP.Jenkins/broker — the secrets directory does not exist; the AstrBot path stays closed."
fi
