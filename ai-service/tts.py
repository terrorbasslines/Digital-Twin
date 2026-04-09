"""
ElevenLabs Text-to-Speech integration.
Uses the REST API directly (no SDK needed — avoids Python 3.14 compatibility issues).
"""

import uuid
import logging
import requests
from pathlib import Path

logger = logging.getLogger(__name__)

ELEVENLABS_API_URL = "https://api.elevenlabs.io/v1"


class ElevenLabsTTS:
    def __init__(self, api_key=""):
        self.api_key = api_key
        self._available = False

        if self.api_key and self.api_key != "your-elevenlabs-api-key":
            # Verify the API key works
            try:
                resp = requests.get(
                    f"{ELEVENLABS_API_URL}/user",
                    headers={"xi-api-key": self.api_key},
                    timeout=5
                )
                if resp.status_code == 200:
                    self._available = True
                    logger.info("ElevenLabs TTS initialized successfully")
                else:
                    logger.warning(f"ElevenLabs API key invalid: {resp.status_code}")
            except Exception as e:
                logger.warning(f"ElevenLabs connection failed: {e}")

    def is_available(self):
        return self._available

    def synthesize(self, text, voice_id="default", output_dir=None):
        """
        Convert text to speech using ElevenLabs REST API.

        Args:
            text: The text to convert to speech
            voice_id: ElevenLabs voice ID (or 'default' for Rachel)
            output_dir: Directory to save the audio file

        Returns:
            Filename of the generated audio file
        """
        if not self._available:
            raise RuntimeError("ElevenLabs not initialized")

        if voice_id == "default":
            voice_id = "onwK4e9ZLuTAKqWW03F9"  # Daniel - Steady Broadcaster (premade, free tier)

        try:
            resp = requests.post(
                f"{ELEVENLABS_API_URL}/text-to-speech/{voice_id}",
                headers={
                    "xi-api-key": self.api_key,
                    "Content-Type": "application/json",
                    "Accept": "audio/mpeg"
                },
                json={
                    "text": text,
                    "model_id": "eleven_multilingual_v2",
                    "voice_settings": {
                        "stability": 0.5,
                        "similarity_boost": 0.75
                    }
                },
                timeout=30
            )

            if resp.status_code != 200:
                raise RuntimeError(f"ElevenLabs API error: {resp.status_code} {resp.text[:200]}")

            filename = f"{uuid.uuid4().hex}.mp3"
            filepath = Path(output_dir) / filename

            with open(filepath, "wb") as f:
                f.write(resp.content)

            logger.info(f"Generated audio: {filename} ({filepath.stat().st_size} bytes)")
            return filename

        except Exception as e:
            logger.error(f"ElevenLabs TTS error: {e}")
            raise
