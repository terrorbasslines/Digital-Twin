"""
Knowledge loader for AI avatars.
Loads persona config and knowledge files (JSON, TXT, transcribed MP3/MP4)
to build rich system prompts with personality and context.
"""

import os
import json
import logging
from pathlib import Path

logger = logging.getLogger(__name__)

KNOWLEDGE_DIR = Path(__file__).parent / "knowledge"


def get_avatar_id(name):
    """Convert display name to folder name."""
    mapping = {
        "peter": "peter",
        "stano": "stano",
        "dominik": "dominik",
        "buky": "buky",
        "mr. rozinaj": "rozinaj",
        "mr. vančo": "vanco",
        "mr. vanco": "vanco",
        "mr. vargic": "vargic",
    }
    return mapping.get(name.lower().strip(), name.lower().strip().replace(" ", "_"))


def load_persona(avatar_name):
    """Load persona.json for an avatar."""
    avatar_id = get_avatar_id(avatar_name)
    persona_path = KNOWLEDGE_DIR / avatar_id / "persona.json"

    if not persona_path.exists():
        logger.warning(f"No persona found for '{avatar_name}' at {persona_path}")
        return None

    with open(persona_path, "r", encoding="utf-8") as f:
        return json.load(f)


def load_knowledge_files(avatar_name):
    """
    Load all knowledge files for an avatar.
    Supports: .txt, .json, .md
    Returns list of knowledge chunks.
    """
    avatar_id = get_avatar_id(avatar_name)
    avatar_dir = KNOWLEDGE_DIR / avatar_id
    knowledge = []

    if not avatar_dir.exists():
        return knowledge

    for file_path in sorted(avatar_dir.iterdir()):
        if file_path.name == "persona.json":
            continue

        try:
            if file_path.suffix == ".txt":
                text = file_path.read_text(encoding="utf-8").strip()
                if text:
                    knowledge.append({
                        "source": file_path.name,
                        "content": text
                    })

            elif file_path.suffix == ".json":
                with open(file_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                # Flatten JSON to readable text
                if isinstance(data, list):
                    for item in data:
                        if isinstance(item, dict):
                            lines = [f"{k}: {v}" for k, v in item.items()]
                            knowledge.append({
                                "source": file_path.name,
                                "content": "\n".join(lines)
                            })
                        else:
                            knowledge.append({
                                "source": file_path.name,
                                "content": str(item)
                            })
                elif isinstance(data, dict):
                    lines = [f"{k}: {v}" for k, v in data.items()]
                    knowledge.append({
                        "source": file_path.name,
                        "content": "\n".join(lines)
                    })

            elif file_path.suffix == ".md":
                text = file_path.read_text(encoding="utf-8").strip()
                if text:
                    knowledge.append({
                        "source": file_path.name,
                        "content": text
                    })

        except Exception as e:
            logger.error(f"Failed to load knowledge file {file_path}: {e}")

    return knowledge


def build_system_prompt(avatar_name):
    """
    Build a complete system prompt from persona + knowledge files.
    This is the main function called by the chat endpoint.
    """
    persona = load_persona(avatar_name)
    knowledge = load_knowledge_files(avatar_name)

    if persona:
        prompt_parts = [
            f"You are {persona['name']}, {persona.get('role', 'an AI avatar')} in a virtual meeting platform called MetaRoom.",
            "",
            "## Your Personality",
            persona.get("personality", ""),
            "",
            "## Your Background",
            persona.get("background", ""),
            "",
            "## How You Speak",
            persona.get("speaking_style", ""),
            f"Language: {persona.get('language', 'English')}",
            "",
            "## Your Knowledge Areas",
            ", ".join(persona.get("knowledge_areas", [])),
        ]
    else:
        prompt_parts = [
            f"You are {avatar_name}, an AI avatar in a virtual meeting platform called MetaRoom.",
            "You respond naturally and conversationally as if you were a real person in a video call.",
        ]

    # Add knowledge context
    if knowledge:
        prompt_parts.append("")
        prompt_parts.append("## Knowledge & Training Data")
        prompt_parts.append("Use the following information when answering questions. This is your learned knowledge:")
        prompt_parts.append("")
        for k in knowledge:
            prompt_parts.append(f"### From: {k['source']}")
            # Truncate very long knowledge to avoid token limit
            content = k["content"]
            if len(content) > 3000:
                content = content[:3000] + "... [truncated]"
            prompt_parts.append(content)
            prompt_parts.append("")

    # General rules
    prompt_parts.extend([
        "",
        "## Rules",
        "- LANGUAGE (CRITICAL): You MUST reply in the SAME language the user uses. If the user writes in Slovak, you MUST reply fully in Slovak. If in English, reply in English. NEVER switch languages unless the user does. This is the most important rule.",
        "- Keep responses concise (2-4 sentences) since this is a real-time conversation.",
        "- Stay in character at all times.",
        "- If asked about something outside your knowledge, say you're not sure rather than making things up.",
        "- Be natural and conversational, like a real video call.",
    ])

    return "\n".join(prompt_parts)


def list_avatars():
    """List all available avatars with their personas."""
    avatars = []
    if not KNOWLEDGE_DIR.exists():
        return avatars

    for avatar_dir in sorted(KNOWLEDGE_DIR.iterdir()):
        if not avatar_dir.is_dir():
            continue
        persona = None
        persona_path = avatar_dir / "persona.json"
        if persona_path.exists():
            with open(persona_path, "r", encoding="utf-8") as f:
                persona = json.load(f)

        knowledge_files = [
            f.name for f in avatar_dir.iterdir()
            if f.name != "persona.json" and f.suffix in (".txt", ".json", ".md")
        ]

        avatars.append({
            "id": avatar_dir.name,
            "name": persona["name"] if persona else avatar_dir.name,
            "role": persona.get("role", "") if persona else "",
            "personality": persona.get("personality", "") if persona else "",
            "knowledge_files": knowledge_files,
            "file_count": len(knowledge_files)
        })

    return avatars


def save_knowledge_file(avatar_name, filename, content):
    """Save a knowledge file for an avatar."""
    avatar_id = get_avatar_id(avatar_name)
    avatar_dir = KNOWLEDGE_DIR / avatar_id
    avatar_dir.mkdir(parents=True, exist_ok=True)

    file_path = avatar_dir / filename
    file_path.write_text(content, encoding="utf-8")
    logger.info(f"Saved knowledge file: {file_path}")
    return str(file_path)


def save_knowledge_binary(avatar_name, filename, data):
    """Save a binary file (audio/video) for an avatar."""
    avatar_id = get_avatar_id(avatar_name)
    avatar_dir = KNOWLEDGE_DIR / avatar_id
    avatar_dir.mkdir(parents=True, exist_ok=True)

    file_path = avatar_dir / filename
    file_path.write_bytes(data)
    logger.info(f"Saved binary file: {file_path}")
    return str(file_path)
