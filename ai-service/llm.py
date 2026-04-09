"""
Ollama LLM integration for AI avatar conversations.
Connects to a locally running Ollama instance.
"""

import requests
import logging

logger = logging.getLogger(__name__)


class OllamaChat:
    def __init__(self, base_url="http://localhost:11434", model="gpt-oss"):
        self.base_url = base_url
        self.model = model

    def is_available(self):
        """Check if Ollama is running and the model is available."""
        try:
            resp = requests.get(f"{self.base_url}/api/tags", timeout=3)
            if resp.status_code == 200:
                models = [m["name"] for m in resp.json().get("models", [])]
                # Check if model (with or without tag) is available
                return any(self.model in m for m in models)
            return False
        except Exception:
            return False

    def chat(self, system_prompt, message, conversation_history=None):
        """
        Send a message to Ollama and get a response.

        Args:
            system_prompt: The persona/system instruction for the AI avatar
            message: The user's current message
            conversation_history: List of prior messages [{"role": "user/assistant", "content": "..."}]

        Returns:
            The AI's response text
        """
        messages = [{"role": "system", "content": system_prompt}]

        # Add conversation history
        if conversation_history:
            for msg in conversation_history:
                messages.append({
                    "role": msg.get("role", "user"),
                    "content": msg.get("content", "")
                })

        # Add current message
        messages.append({"role": "user", "content": message})

        try:
            resp = requests.post(
                f"{self.base_url}/api/chat",
                json={
                    "model": self.model,
                    "messages": messages,
                    "stream": False,
                    "options": {
                        "temperature": 0.7,
                        "top_p": 0.9,
                        "num_predict": 256  # Keep responses concise for voice
                    }
                },
                timeout=60
            )

            if resp.status_code == 200:
                data = resp.json()
                return data.get("message", {}).get("content", "I couldn't generate a response.")
            else:
                logger.error(f"Ollama error: {resp.status_code} - {resp.text}")
                return "I'm having trouble responding right now."

        except requests.exceptions.Timeout:
            logger.error("Ollama request timed out")
            return "I need a moment to think. Please try again."
        except Exception as e:
            logger.error(f"Ollama error: {e}")
            raise
