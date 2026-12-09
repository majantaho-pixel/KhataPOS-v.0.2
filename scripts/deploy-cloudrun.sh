#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${GCP_PROJECT_ID:-${GOOGLE_CLOUD_PROJECT:-}}"
REGION="${GCP_REGION:-asia-south1}"
SERVICE_NAME="${CLOUD_RUN_SERVICE:-khatapos}"

if [[ -z "${PROJECT_ID}" ]]; then
  echo "Error: Set GCP_PROJECT_ID (or GOOGLE_CLOUD_PROJECT) before deploying." >&2
  exit 1
fi

IMAGE="gcr.io/${PROJECT_ID}/${SERVICE_NAME}:$(date +%Y%m%d-%H%M%S)"

echo "Building container image ${IMAGE}..."
gcloud builds submit --project "${PROJECT_ID}" --tag "${IMAGE}" .

echo "Deploying ${SERVICE_NAME} to Cloud Run (${REGION})..."
gcloud run deploy "${SERVICE_NAME}" \
  --project "${PROJECT_ID}" \
  --region "${REGION}" \
  --image "${IMAGE}" \
  --platform managed \
  --allow-unauthenticated \
  --port 8080 \
  --set-env-vars "NODE_ENV=production,KHATAPOS_MODE=auto,KHATAPOS_STRICT_CLOUD=false"

echo "Deployment complete."
