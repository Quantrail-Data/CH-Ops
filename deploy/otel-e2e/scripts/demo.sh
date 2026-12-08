#!/bin/sh
# Starts or stops the OpenTelemetry Demo with the lab settings.
#   scripts/demo.sh up     - start (the first start downloads about 5 GB)
#   scripts/demo.sh down   - stop and remove the demo containers
#   scripts/demo.sh ps     - show the demo containers
# The demo runs with its Kafka services, and without its own observability
# tools: the lab backends replace them.
set -e

LAB_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEMO_DIR="${LAB_DIR}/opentelemetry-demo"
if [ ! -d "${DEMO_DIR}" ]; then
  echo "Run scripts/get-demo.sh first."
  exit 1
fi
cd "${DEMO_DIR}"

COMPOSE="docker compose --env-file .env --env-file .env.override -f compose.yaml -f compose.full.yaml -f compose.extras.yaml"
case "$1" in
  up) ${COMPOSE} up --detach --remove-orphans ;;
  down) ${COMPOSE} down ;;
  ps) ${COMPOSE} ps ;;
  *) echo "Use: scripts/demo.sh up | down | ps"; exit 1 ;;
esac
