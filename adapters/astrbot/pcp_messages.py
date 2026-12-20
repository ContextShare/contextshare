"""Extract the current platform message without reading model or quoted context."""
from __future__ import annotations

import re


_MARKERS = {
    "reply": "[reply]",
    "forward": "[forwarded message]",
    "node": "[forwarded message]",
    "nodes": "[forwarded message]",
    "image": "[image]",
    "record": "[voice]",
    "audio": "[voice]",
    "video": "[video]",
    "file": "[file]",
    "face": "[face]",
}


def component_type(part) -> str:
    """AstrBot components use a string enum. toDict() uses lower-case types."""
    kind = part.get("type") if isinstance(part, dict) else getattr(part, "type", type(part).__name__)
    kind = getattr(kind, "value", kind)
    return kind.lower() if isinstance(kind, str) else ""


def _field(part, name):
    if isinstance(part, dict):
        data = part.get("data", part)
        return data.get(name) if isinstance(data, dict) else None
    return getattr(part, name, None)


def _text(value) -> str:
    return value if isinstance(value, str) else ""


def _mention(part, kind: str, self_id: str, inline: set[str]) -> str:
    target = _field(part, "qq")
    if kind == "atall" or target == "all":
        return "" if "all" in inline else "@all"
    if type(target) not in (str, int) or not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", str(target)):
        return "[mention]"
    # QQ Official inserts a synthetic bot mention. Telegram can also retain
    # @handles within the Plain text alongside separate At components.
    if str(target) in (self_id, "qq_official") or str(target).lower() in inline:
        return ""
    return f"@{target}"


def _strip_wake_prefix(event, texts: list[str]) -> None:
    """Honor AstrBot's wake check only when it removed a known text prefix."""
    if not getattr(event, "is_at_or_wake_command", False):
        return
    original = _text(getattr(getattr(event, "message_obj", None), "message_str", None)).strip()
    get_text = getattr(event, "get_message_str", None)
    current = _text(get_text()).strip() if callable(get_text) else ""
    joined = "".join(texts)
    # Never splice new content from the flattened text into the chain.
    if not current or current == original or original != joined.strip() or not original.endswith(current):
        return
    remaining = len(joined.rstrip()) - len(current)
    for index, text in enumerate(texts):
        trimmed = min(remaining, len(text))
        texts[index] = text[trimmed:]
        remaining -= trimmed
        if not remaining:
            break


def platform_message(event) -> tuple[str, list]:
    """Keep top-level components in order, including speech converted to Plain."""
    message = getattr(event, "message_obj", None)
    get_messages = getattr(event, "get_messages", None)
    chain = get_messages() if callable(get_messages) else getattr(message, "message", None)
    segments = list(chain) if isinstance(chain, (list, tuple)) else []
    if not segments:
        get_text = getattr(event, "get_message_str", None)
        raw = get_text() if callable(get_text) else getattr(message, "message_str", None)
        return _text(raw).strip(), segments

    # AstrBot 4.29 appends transcribed Reply audio to the flattened message.
    # Never fall back to that string for structured messages, even empty ones.
    parts = [(component_type(part), part) for part in segments]
    texts = [_text(_field(part, "text")) if kind in ("plain", "text") else "" for kind, part in parts]
    _strip_wake_prefix(event, texts)
    inline = {name.lower() for name in re.findall(r"(?<!\w)@([A-Za-z0-9_]+)", "".join(texts))}
    get_self_id = getattr(event, "get_self_id", None)
    self_id = str(get_self_id() if callable(get_self_id) else getattr(message, "self_id", ""))

    out = []
    last_marker = False
    for (kind, part), text in zip(parts, texts):
        marker = kind not in ("plain", "text")
        if kind in ("at", "atall"):
            text = _mention(part, kind, self_id, inline)
        elif marker:
            # No traversal of Reply.chain, forwarded nodes, raw JSON,
            # callback payloads, file paths or URL-bearing components.
            text = _MARKERS.get(kind, "[non-text message]")
        if not text:
            continue
        if out and (last_marker or marker) and not out[-1][-1].isspace() and not text[0].isspace():
            out.append(" ")
        out.append(text)
        last_marker = marker
    return "".join(out).strip(), segments
