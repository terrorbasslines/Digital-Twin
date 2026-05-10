#!/usr/bin/env bash
# Wrapper to start the Python AI service with the venv activated.
# Used by PM2 ecosystem.config.js (or invoke manually).

set -euo pipefail
cd "$(dirname "$0")/../ai-service"

if [ -d venv ]; then
  source venv/bin/activate
fi

exec python3 main.py
