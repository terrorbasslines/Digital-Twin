"""
MetaRoom AI Avatar Microservice

Flow:
  User speaks -> Speech-to-Text (Whisper) -> Ollama LLM -> ElevenLabs TTS -> Audio response

Endpoints:
  POST /chat              - Send text message, get AI text + audio response
  POST /chat-with-knowledge - Chat using persona + knowledge files
  POST /speech-to-text    - Convert audio to text
  GET  /avatars           - List all avatars with personas
  GET  /avatars/<id>/knowledge - List knowledge files for an avatar
  POST /avatars/<id>/knowledge - Upload knowledge file (JSON, TXT, MP3, MP4)
  POST /avatars/<id>/persona  - Update avatar persona
  GET  /health            - Health check
"""

import os
import json
import base64
import tempfile
import logging
from pathlib import Path

from flask import Flask, request, jsonify, send_file
from flask_cors import CORS
from dotenv import load_dotenv

from llm import OllamaChat
from knowledge_loader import (
    build_system_prompt, load_persona, load_knowledge_files,
    list_avatars, save_knowledge_file, save_knowledge_binary, get_avatar_id,
    KNOWLEDGE_DIR
)

from tts import ElevenLabsTTS

try:
    from stt import WhisperSTT
except ImportError:
    WhisperSTT = None
    logging.warning("Whisper STT not available (missing package)")

# Load .env from project root (parent of ai-service/)
load_dotenv(Path(__file__).parent.parent / ".env")

app = Flask(__name__)
CORS(app)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Initialize services
llm = OllamaChat(
    base_url=os.getenv("OLLAMA_URL", "http://localhost:11434"),
    model=os.getenv("OLLAMA_MODEL", "llama3.2")
)

tts = ElevenLabsTTS(api_key=os.getenv("ELEVENLABS_API_KEY", ""))
stt = WhisperSTT() if WhisperSTT else None

# Store generated audio files
AUDIO_DIR = Path(tempfile.gettempdir()) / "metaroom_audio"
AUDIO_DIR.mkdir(exist_ok=True)


@app.route("/health", methods=["GET"])
def health():
    # Fetch Ollama model details
    ollama_info = {"running": False, "model": llm.model, "models_available": []}
    try:
        import requests as req
        resp = req.get(f"{llm.base_url}/api/tags", timeout=3)
        if resp.status_code == 200:
            ollama_info["running"] = True
            models = resp.json().get("models", [])
            ollama_info["models_available"] = [
                {"name": m["name"], "size": m.get("size", 0), "modified": m.get("modified_at", "")}
                for m in models
            ]
    except Exception:
        pass

    return jsonify({"status": "ok", "services": {
        "llm": llm.is_available(),
        "tts": tts.is_available() if tts else False,
        "stt": stt is not None
    }, "ollama": ollama_info})


@app.route("/chat", methods=["POST"])
def chat():
    """Basic chat with a provided system prompt."""
    data = request.json

    if not data or "message" not in data:
        return jsonify({"error": "message is required"}), 400

    system_prompt = data.get("system_prompt", "You are a helpful assistant.")
    message = data["message"]
    history = data.get("conversation_history", [])
    voice_id = data.get("voice_id", "default")

    logger.info(f"Chat request: {message[:100]}...")

    try:
        response_text = llm.chat(system_prompt, message, history)
    except Exception as e:
        logger.error(f"LLM error: {e}")
        return jsonify({"error": "LLM service failed", "text": "I'm having trouble thinking right now."}), 500

    logger.info(f"LLM response: {response_text[:100]}...")

    audio_url = None
    try:
        if tts and tts.is_available():
            audio_filename = tts.synthesize(response_text, voice_id, AUDIO_DIR)
            audio_url = f"/audio/{audio_filename}"
    except Exception as e:
        logger.error(f"TTS error: {e}")

    return jsonify({
        "text": response_text,
        "audio_url": audio_url
    })


@app.route("/chat-with-knowledge", methods=["POST"])
def chat_with_knowledge():
    """
    Chat using persona + knowledge files.
    Builds system prompt automatically from the avatar's persona.json and knowledge files.

    Request JSON:
    {
        "avatar_name": "Peter",
        "message": "What do you know about AI?",
        "conversation_history": [...]
    }
    """
    data = request.json

    if not data or "message" not in data:
        return jsonify({"error": "message is required"}), 400

    avatar_name = data.get("avatar_name", "AI Avatar")
    message = data["message"]
    history = data.get("conversation_history", [])

    # Build rich system prompt from persona + knowledge
    system_prompt = build_system_prompt(avatar_name)
    logger.info(f"Chat with knowledge [{avatar_name}]: {message[:100]}...")
    logger.info(f"System prompt length: {len(system_prompt)} chars")

    try:
        response_text = llm.chat(system_prompt, message, history)
    except Exception as e:
        logger.error(f"LLM error: {e}")
        return jsonify({"error": "LLM service failed", "text": "I'm having trouble thinking right now."}), 500

    logger.info(f"LLM response: {response_text[:100]}...")

    audio_url = None
    try:
        if tts and tts.is_available():
            persona = load_persona(avatar_name)
            voice_id = persona.get("voice_id", "default") if persona else "default"
            audio_filename = tts.synthesize(response_text, voice_id, AUDIO_DIR)
            audio_url = f"/audio/{audio_filename}"
    except Exception as e:
        logger.error(f"TTS error: {e}")

    return jsonify({
        "text": response_text,
        "audio_url": audio_url
    })


# ═══════════ AVATAR MANAGEMENT ═══════════

@app.route("/avatars", methods=["GET"])
def get_avatars():
    """List all avatars with their personas and knowledge file counts."""
    return jsonify({"avatars": list_avatars()})


@app.route("/avatars/<avatar_id>/knowledge", methods=["GET"])
def get_knowledge(avatar_id):
    """List knowledge files for a specific avatar."""
    avatar_dir = KNOWLEDGE_DIR / avatar_id
    if not avatar_dir.exists():
        return jsonify({"error": "Avatar not found"}), 404

    files = []
    for f in sorted(avatar_dir.iterdir()):
        if f.name == "persona.json":
            continue
        files.append({
            "name": f.name,
            "size": f.stat().st_size,
            "type": f.suffix.lstrip(".")
        })

    persona = None
    persona_path = avatar_dir / "persona.json"
    if persona_path.exists():
        with open(persona_path, "r", encoding="utf-8") as pf:
            persona = json.load(pf)

    return jsonify({"avatar_id": avatar_id, "persona": persona, "files": files})


@app.route("/avatars/<avatar_id>/knowledge", methods=["POST"])
def upload_knowledge(avatar_id):
    """
    Upload a knowledge file for an avatar.

    Supports:
    - JSON body: {"filename": "notes.txt", "content": "text content here"}
    - Multipart file upload: file field with .txt, .json, .md, .mp3, .mp4
    """
    avatar_dir = KNOWLEDGE_DIR / avatar_id
    avatar_dir.mkdir(parents=True, exist_ok=True)

    # Handle multipart file upload
    if "file" in request.files:
        file = request.files["file"]
        if not file.filename:
            return jsonify({"error": "No filename provided"}), 400

        ext = Path(file.filename).suffix.lower()
        allowed = {".txt", ".json", ".md", ".mp3", ".mp4"}
        if ext not in allowed:
            return jsonify({"error": f"File type {ext} not supported. Use: {', '.join(allowed)}"}), 400

        # For audio/video, save the file and transcribe if possible
        if ext in (".mp3", ".mp4"):
            # Save original file
            file_path = avatar_dir / file.filename
            file.save(str(file_path))

            # Try to transcribe
            transcribed_text = None
            if stt:
                try:
                    transcribed_text = stt.transcribe(str(file_path))
                except Exception as e:
                    logger.error(f"Transcription failed for {file.filename}: {e}")

            if transcribed_text:
                # Save transcription as .txt
                txt_name = Path(file.filename).stem + "_transcribed.txt"
                txt_path = avatar_dir / txt_name
                txt_path.write_text(transcribed_text, encoding="utf-8")
                return jsonify({
                    "message": f"File uploaded and transcribed",
                    "file": file.filename,
                    "transcription_file": txt_name,
                    "transcribed_text": transcribed_text[:500]
                })
            else:
                return jsonify({
                    "message": f"File uploaded but transcription not available (Whisper not installed). Add a .txt version manually.",
                    "file": file.filename
                })
        else:
            # Text-based files — save directly
            file_path = avatar_dir / file.filename
            file.save(str(file_path))
            return jsonify({"message": "File uploaded", "file": file.filename})

    # Handle JSON body upload
    data = request.json
    if data and "filename" in data and "content" in data:
        save_knowledge_file(avatar_id, data["filename"], data["content"])
        return jsonify({"message": "File saved", "file": data["filename"]})

    return jsonify({"error": "Provide a file upload or JSON with filename and content"}), 400


@app.route("/avatars/<avatar_id>/knowledge/<filename>", methods=["DELETE"])
def delete_knowledge(avatar_id, filename):
    """Delete a knowledge file."""
    file_path = KNOWLEDGE_DIR / avatar_id / filename
    if not file_path.exists():
        return jsonify({"error": "File not found"}), 404
    if filename == "persona.json":
        return jsonify({"error": "Cannot delete persona.json, update it instead"}), 400

    file_path.unlink()
    return jsonify({"message": f"Deleted {filename}"})


@app.route("/avatars/<avatar_id>/persona", methods=["GET"])
def get_persona(avatar_id):
    """Get avatar persona."""
    persona_path = KNOWLEDGE_DIR / avatar_id / "persona.json"
    if not persona_path.exists():
        return jsonify({"error": "Persona not found"}), 404

    with open(persona_path, "r", encoding="utf-8") as f:
        return jsonify(json.load(f))


@app.route("/avatars/<avatar_id>/persona", methods=["POST"])
def update_persona(avatar_id):
    """Update avatar persona."""
    data = request.json
    if not data:
        return jsonify({"error": "JSON body required"}), 400

    avatar_dir = KNOWLEDGE_DIR / avatar_id
    avatar_dir.mkdir(parents=True, exist_ok=True)

    persona_path = avatar_dir / "persona.json"

    # Merge with existing if present
    existing = {}
    if persona_path.exists():
        with open(persona_path, "r", encoding="utf-8") as f:
            existing = json.load(f)

    existing.update(data)

    with open(persona_path, "w", encoding="utf-8") as f:
        json.dump(existing, f, indent=2, ensure_ascii=False)

    return jsonify({"message": "Persona updated", "persona": existing})


# ═══════════ OTHER ENDPOINTS ═══════════

@app.route("/speech-to-text", methods=["POST"])
def speech_to_text():
    """Convert audio to text using faster-whisper."""
    if not stt:
        return jsonify({"error": "Speech-to-text not available"}), 503

    data = request.json
    if not data or "audio" not in data:
        return jsonify({"error": "audio data is required"}), 400

    try:
        audio_bytes = base64.b64decode(data["audio"])
        # Browser sends webm format — faster-whisper handles it via ffmpeg/av
        with tempfile.NamedTemporaryFile(suffix=".webm", delete=False) as f:
            f.write(audio_bytes)
            temp_path = f.name

        text = stt.transcribe(temp_path)
        os.unlink(temp_path)
        return jsonify({"text": text})

    except Exception as e:
        logger.error(f"STT error: {e}")
        return jsonify({"error": "Speech-to-text failed"}), 500


@app.route("/audio/<filename>", methods=["GET"])
def serve_audio(filename):
    """Serve generated audio files."""
    filepath = AUDIO_DIR / filename
    if not filepath.exists():
        return jsonify({"error": "Audio not found"}), 404
    return send_file(str(filepath), mimetype="audio/mpeg")


if __name__ == "__main__":
    port = int(os.getenv("AI_PORT", 5000))
    logger.info(f"Starting AI service on port {port}")
    app.run(host="0.0.0.0", port=port, debug=False)
