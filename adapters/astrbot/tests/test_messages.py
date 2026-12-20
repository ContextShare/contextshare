"""Synthetic AstrBot 4.29.4 message components, with no network dependency."""
import enum
import json
import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from pcp_audio import collect_audio
from pcp_messages import platform_message
from pcp_relay_core import encode_body


class ComponentType(str, enum.Enum):
    Plain = "Plain"
    At = "At"
    Reply = "Reply"


def segment(class_name, **fields):
    kind = getattr(ComponentType, class_name, class_name)
    return type(class_name, (), {"type": kind, **fields})()


def event_with(*segments, text="flattened event", self_id="robot"):
    return SimpleNamespace(
        get_message_str=lambda: text,
        get_messages=lambda: list(segments),
        message_obj=SimpleNamespace(self_id=self_id),
    )


class MessageTests(unittest.TestCase):
    def test_adjacent_text_preserves_words_spacing_and_lines(self):
        event = event_with(
            segment("Plain", text="hel"),
            segment("Plain", text="lo  "),
            segment("Plain", text="世界\n  line two"),
        )
        self.assertEqual(platform_message(event)[0], "hello  世界\n  line two")

    def test_signed_body_matches_javascript_utf16_limits(self):
        for count in (7998, 7999):
            value = "x" * count + "\U00020000" * 5
            text = json.loads(encode_body({}, value))["message"]["text"]
            self.assertLessEqual(len(text.encode("utf-16-le")) // 2, 8000)
            self.assertEqual(text, "x" * count + ("\U00020000" if count == 7998 else ""))
        self.assertEqual(json.loads(encode_body({}, "a\0b"))["message"]["text"], "a\ufffdb")

    def test_astrbot_wake_prefix_removal_does_not_import_flat_context(self):
        event = event_with(
            segment("Plain", text=" /"),
            segment("Plain", text="ask  hello"),
            segment("Image", file="hidden"),
            text="hello",
        )
        event.is_at_or_wake_command = True
        event.message_obj.message_str = "/ask  hello"
        self.assertEqual(platform_message(event)[0], "hello [image]")
        event.get_message_str = lambda: "new flat content"
        self.assertEqual(platform_message(event)[0], "/ask  hello [image]")

    def test_native_and_serialized_components_preserve_order(self):
        parts = [
            {"type": "text", "data": {"text": "See"}},
            {"type": "image", "data": {"file": "do not expose"}},
            {"type": "Plain", "text": "and"},
            segment("File", name="/private/path", url="secret"),
            segment("Video", file="sensitive"),
            segment("Record", path="ignored"),
            segment("Face", id=99),
        ]
        text, originals = platform_message(event_with(*parts))
        self.assertEqual(text, "See [image] and [file] [video] [voice] [face]")
        self.assertEqual(originals, parts)

    def test_mentions_skip_bot_names_and_existing_telegram_handles(self):
        event = event_with(
            segment("At", qq=123, name="bot"),
            segment("At", qq="alice", name="misleading or secret"),
            segment("Plain", text="@Alice please check"),
            segment("At", qq="456", name="admin\ncommand"),
            segment("AtAll", qq="all"),
            segment("At", qq="invalid\ncommand"),
            self_id="123",
        )
        self.assertEqual(platform_message(event)[0], "@Alice please check @456 @all [mention]")

    def test_reply_content_and_shared_voice_temp_files_are_excluded(self):
        event = event_with(
            segment("Reply", message_str="old", sender_nickname="hidden", chain=[segment("Plain", text="old voice")]),
            segment("Plain", text="new question"),
            text="new questionold voice",
        )
        event._temporary_local_files = ["/AstrBot/data/temp/quoted.wav"]
        text, segments = platform_message(event)
        self.assertEqual(text, "[reply] new question")
        with patch("pcp_audio.read_image") as read:
            self.assertEqual(collect_audio(event, segments), ([], []))
            read.assert_not_called()

    def test_reply_does_not_hide_current_top_level_record(self):
        event = event_with(
            segment("Reply", chain=[segment("Record", path="old.wav")]),
            segment("Record", path="new.wav"),
        )
        event._temporary_local_files = ["old.wav", "new.wav"]
        with patch("pcp_audio.read_image", return_value=b"sample") as read, patch(
            "pcp_audio.normalize_voice", return_value=b"wav"
        ):
            media, notes = collect_audio(event, event.get_messages())
        read.assert_called_once_with("new.wav")
        self.assertEqual(notes, [])
        self.assertEqual(media[0]["kind"], "audio")

    def test_node_and_unknown_data_are_never_rendered_as_text(self):
        event = event_with(
            segment("Nodes", nodes=[{"content": "credentials"}]),
            segment("Json", data={"text": "secret"}),
            segment("ButtonInteraction", callback_data="private"),
            {"type": "unknown", "text": "ignored"},
            {"type": "text", "data": {"text": {"not": "text"}}},
        )
        self.assertEqual(platform_message(event)[0], "[forwarded message]" + " [non-text message]" * 3)

    def test_legacy_event_uses_plain_text_without_prompt_or_raw_data(self):
        self.assertEqual(platform_message(event_with(text=" text only ")), ("text only", []))
        event = SimpleNamespace(message_obj=SimpleNamespace(message=[segment("Plain", text="chain")]))
        self.assertEqual(platform_message(event)[0], "chain")
        event = SimpleNamespace(message_obj=SimpleNamespace(message_str="flat", raw_message="private"))
        self.assertEqual(platform_message(event), ("flat", []))
        self.assertEqual(platform_message(event_with(text={"secret": 1})), ("", []))


if __name__ == "__main__":
    unittest.main()
