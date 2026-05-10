#!/usr/bin/env bash
# =====================================================
# MetaRoom — Linux server installation script
# Tested on: Ubuntu 22.04 / Debian 12
# Run as a regular user with sudo privileges:
#   bash scripts/install.sh
# =====================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> MetaRoom installation starting in: $ROOT_DIR"

# --- 1. System packages ---
echo "==> Installing system packages..."
sudo apt-get update -y
sudo apt-get install -y \
  curl \
  build-essential \
  python3 python3-pip python3-venv \
  ffmpeg \
  libgl1 libglib2.0-0 \
  ca-certificates

# --- 2. Node.js 20 LTS ---
if ! command -v node >/dev/null 2>&1; then
  echo "==> Installing Node.js 20 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
else
  echo "==> Node.js already installed ($(node -v))"
fi

# --- 3. PM2 process manager ---
if ! command -v pm2 >/dev/null 2>&1; then
  echo "==> Installing PM2..."
  sudo npm install -g pm2
else
  echo "==> PM2 already installed"
fi

# --- 4. Ollama (local LLM) ---
if ! command -v ollama >/dev/null 2>&1; then
  echo "==> Installing Ollama..."
  curl -fsSL https://ollama.com/install.sh | sh
else
  echo "==> Ollama already installed"
fi

# --- 5. Pull the LLM model ---
OLLAMA_MODEL="${OLLAMA_MODEL:-llama3.2}"
echo "==> Pulling Ollama model: $OLLAMA_MODEL (this may take a while)..."
ollama pull "$OLLAMA_MODEL" || echo "WARN: failed to pull $OLLAMA_MODEL — pull manually later"

# --- 6. Node.js project deps ---
echo "==> Installing Node.js dependencies..."
npm install --omit=dev

# --- 7. Python venv for AI service ---
echo "==> Setting up Python virtual environment..."
cd ai-service
if [ ! -d venv ]; then
  python3 -m venv venv
fi
source venv/bin/activate
pip install --upgrade pip wheel
pip install -r requirements.txt
deactivate
cd ..

# --- 8. Initialize database ---
echo "==> Initializing SQLite database..."
node server/db/setup.js || echo "WARN: db setup failed — may already exist"

# --- 9. Create logs directory ---
mkdir -p logs

# --- 10. .env handling ---
if [ ! -f .env ]; then
  echo "==> No .env found — copying from template"
  cp .env.example .env
  echo ""
  echo "  ⚠️  Edit .env now and set:"
  echo "     - JWT_SECRET (use: openssl rand -hex 32)"
  echo "     - ELEVENLABS_API_KEY (optional, for AI voice)"
  echo "     - CAMERA_RTSP_URL (optional, for camera detection)"
  echo ""
fi

echo ""
echo "==> Installation complete!"
echo ""
echo "Next steps:"
echo "  1. Edit .env (see warnings above)"
echo "  2. Start services:    npm run pm2:start"
echo "  3. Check status:      npm run pm2:status"
echo "  4. View logs:         npm run pm2:logs"
echo "  5. Auto-start on boot: pm2 save && pm2 startup"
echo ""
echo "MetaRoom will be available at:  http://<server-ip>:${PORT:-3000}"
