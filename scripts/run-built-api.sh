#!/bin/sh
# Launch the self-healing production API supervisor (crash-restart, /api/mpp/health check,
# hot-reload on atomic bundle promotion, and missing-bundle auto-rebuild).
exec node scripts/supervise-prod-api.mjs
