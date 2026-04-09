"""
Speech-to-Text using faster-whisper (CTranslate2-based).
Works on Python 3.14, no compilation needed.
"""

import logging

logger = logging.getLogger(__name__)


class WhisperSTT:
    def __init__(self, model_size="base"):
        self.model = None
        self.model_size = model_size

    def _load_model(self):
        """Lazy-load the Whisper model."""
        if self.model is None:
            try:
                from faster_whisper import WhisperModel
                logger.info(f"Loading faster-whisper model: {self.model_size}")
                self.model = WhisperModel(self.model_size, device="cpu", compute_type="int8")
                logger.info("Whisper model loaded successfully")
            except Exception as e:
                logger.error(f"Failed to load Whisper model: {e}")
                raise

    def transcribe(self, audio_path):
        """
        Transcribe an audio file to text.

        Args:
            audio_path: Path to the audio file (WAV, WebM, MP3, etc.)

        Returns:
            Transcribed text string
        """
        self._load_model()

        try:
            # First pass: detect language
            _, info = self.model.transcribe(audio_path, beam_size=1)
            detected = info.language
            # If detected language is unexpected (not sk/en/cs), default to Slovak
            if detected not in ("sk", "en", "cs"):
                detected = "sk"
            logger.info(f"Detected language: {detected}")

            segments, info = self.model.transcribe(
                audio_path,
                language=detected,
                beam_size=5
            )

            text = " ".join(segment.text for segment in segments).strip()
            logger.info(f"Transcribed ({info.language}): {text[:100]}...")
            return text

        except Exception as e:
            logger.error(f"Transcription error: {e}")
            raise
