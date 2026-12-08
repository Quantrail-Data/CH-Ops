#!/bin/sh
# Downloads the OpenTelemetry Demo (release 3.1.0) into the folder
# "opentelemetry-demo" next to this lab folder, and copies the lab settings
# into it. Run it from the folder deploy/otel-e2e.
set -e

DEMO_TAG="3.1.0"
LAB_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEMO_DIR="${LAB_DIR}/opentelemetry-demo"

if [ ! -d "${DEMO_DIR}" ]; then
  git clone --depth 1 --branch "${DEMO_TAG}" https://github.com/open-telemetry/opentelemetry-demo.git "${DEMO_DIR}"
fi

cp "${LAB_DIR}/demo/otelcol-config-extras.yml" "${DEMO_DIR}/src/otel-collector/otelcol-config-extras.yml"
cp "${LAB_DIR}/demo/compose.extras.yaml" "${DEMO_DIR}/compose.extras.yaml"
cp "${LAB_DIR}/demo/.env.override" "${DEMO_DIR}/.env.override"

echo "The OpenTelemetry Demo is in ${DEMO_DIR}, with the lab settings."
