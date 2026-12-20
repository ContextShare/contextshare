# ContextShare for AstrBot

Version 0.4.0 relays the current AstrBot message to OpenClaw through the
ContextShare broker. It uses the Python standard library and AstrBot's
provider API. Existing installations keep the `astrbot_plugin_pcp_relay`
directory, `pcp_relay` provider type and credential file.

## What a turn contains

The relay reads the platform message chain in order. It keeps adjacent
`Plain` text, line breaks, captions and speech transcribed by AstrBot.
It formats mentions as `@id` or `@all`, skips the bot's own mention and
marks images, voice messages, files and videos in the text. The broker
receives at most 8,000 UTF-16 code units including any group attribution.

Replies and forwards contribute markers such as `[reply]`. Their quoted
messages, nested attachments and sender names stay out of the new turn.
AstrBot 4.29.4 can append quoted speech to its flattened text and mix
quoted WAV files with current ones. The relay reads flat event text only
when the chain is absent or empty. It skips temporary WAV recovery on
replies and forwards where only the original top-level recordings can be
attributed safely. The relay never substitutes the model prompt, persona,
history, tool input or a raw platform event for missing text.

## Identity and access

The `on_llm_request` hook builds a stamp from platform metadata, chat type,
group ID, sender ID, message ID, time and a fresh nonce. Group history also
includes a platform-derived principal and an escaped, untrusted display
name. Names and message content grant no access.

The provider signs `{stamp, message}` with HMAC-SHA256 and sends it to the
loopback broker with the AstrBot ingress credential. ContextShare verifies
the stamp and selects the agent and readable sessions. A missing stamp,
unusable credentials, broker outage or refusal stops the event. An
OpenClaw error (`502`) triggers AstrBot's ordinary failure message. Give
other plugins' background LLM tasks their own provider. A call without a
platform session returns an error and leaves the pending turn alone.

## Install

1. Copy this directory (without `tests/`) to
   `data/plugins/astrbot_plugin_pcp_relay/` (or run
   `deploy/plugins/sync_astrbot_relay.sh` from the ContextShare repo).
2. Follow [the broker guide](../../docs/broker.md) to create an ingress
   credential. Save `{"token": "pcps_…", "signing_key": "<64 hex>"}` in
   `data/plugin_data/astrbot_plugin_pcp_relay/credentials.json`. Assign the
   file to AstrBot's user and set mode 600. The relay refuses credentials
   with any group or world permissions.
3. Add the provider source and provider to `cmd_config.json`.

   ```json
   {"id": "pcp_relay", "type": "pcp_relay", "provider_type": "chat_completion", "enable": true,
    "key": [""], "broker_url": "http://127.0.0.1:3101",
    "credentials_file": "/AstrBot/data/plugin_data/astrbot_plugin_pcp_relay/credentials.json", "timeout": 240}
   {"id": "pcp_relay/broker", "provider_source_id": "pcp_relay", "model": "broker", "enable": true, "modalities": ["text"]}
   ```

4. Select `pcp_relay/broker` as the profile's chat provider
   (`agent_runner.config.model.provider_id`), with no fallback providers (a
   fallback would bypass the identity check).

Use loopback HTTP or HTTPS for `broker_url`. The broker holds the OpenClaw
gateway token.

## Media and execution

Each tool execution requires a live broker grant and the private adapter
policy. Unlisted groups stay restricted. AstrBot collects images from
top-level platform components and up to one voice recording. It signs the
bytes with the turn. ContextShare stores normalized images and voice with
the authorized history. The `pcp_attachment` tool permits authorized image
recall. Platform media URLs and credentials stay out of public streams.

With the inline-media OpenClaw gateway patch, MEDIA directives and structured
attachments become AstrBot Image, Record or Video components. ContextShare
saves the attachments before delivery and records signed acceptance or
failure receipts. Replies can contain media alone. Missing files and storage
failures produce errors. Each direction supports up to four files totaling
six MiB. Outgoing local files must be inside the responding agent's workspace.

## Tests

Run `python -m unittest discover -s tests` in this directory on Linux. The
tests use synthetic platform events and a stub AstrBot API. The credential
checks require POSIX file permissions.
