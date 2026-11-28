# OpenAI API notes (checked 2026-11-28)

Sources: `platform.openai.com/docs/*` now redirects to `developers.openai.com/api/docs/*`. Pages read:
realtime-webrtc, realtime-conversations, realtime-vad, realtime-models-prompting, realtime client-events and
server-events reference, realtime client_secrets reference, structured-outputs, reasoning, models, pricing,
plus the openai-node README and `docs/structured-outputs.md`.

Items marked **(verify)** were only seen in summarised parts of long pages. Check them on the first real run.

## Realtime (voice mode)

### Ephemeral key (server)
```
POST https://api.openai.com/v1/realtime/client_secrets
Authorization: Bearer $OPENAI_API_KEY
Content-Type: application/json

{ "expires_after": { "anchor": "created_at", "seconds": 600 },
  "session": { "type": "realtime", "model": "gpt-realtime-2.1", "instructions": "...",
               "audio": { "output": { "voice": "cedar" } }, "tools": [...] } }
```
Response: `value` (`ek_...`, the ephemeral key), `expires_at` (unix seconds), `session` (effective session).
The key only authorises creating a session; a started session can outlive it. Max session length 60 min.

### WebRTC SDP exchange (browser)
```
POST https://api.openai.com/v1/realtime/calls
Authorization: Bearer ek_...
Content-Type: application/sdp
body: offer.sdp            → response body: answer SDP
```
- Model is fixed at mint time, not in the query string.
- Data channel label: `oai-events` (create before `createOffer()`).
- Audio format is negotiated by SDP: omit `audio.input.format` / `audio.output.format`.

### Session config (`session.update` → `{ type: "session.update", session: {...} }`)
- `type: "realtime"`, `model`, `instructions`, `output_modalities: ["audio"]`
- `audio.input.transcription: { model: "gpt-4o-mini-transcribe", language: "en" }` (off by default; we turn it on)
- `audio.input.noise_reduction: { type: "near_field" }` (headset) or `"far_field"`
- `audio.input.turn_detection`:
  - `{ type: "semantic_vad", eagerness: "low"|"medium"|"high"|"auto", create_response, interrupt_response }`
    (low waits up to 8 s, medium 4 s, high 2 s)
  - `{ type: "server_vad", threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500, idle_timeout_ms, create_response, interrupt_response }`
  - `null` = manual turns (push-to-talk): client sends `input_audio_buffer.commit` then `response.create`
- `audio.output.voice` (locked after the first audio of the session), `audio.output.speed` 0.25–1.5
- `tools: [{ type: "function", name, description, parameters }]`, `tool_choice: "auto"`
- `max_output_tokens` 1–4096 or `"inf"`
- `reasoning: { effort: "minimal"|"low"|... }` for reasoning realtime models (gpt-realtime-2, 2.1; default low) **(verify for -mini)**
- `voice` and `model` cannot change via `session.update`; everything else can, any time.

### Models and voices
- Realtime models: `gpt-realtime-2.1` (recommended), `gpt-realtime-2.1-mini`, `gpt-realtime-2`, `gpt-realtime`, `gpt-realtime-mini`.
- Voices: `alloy, ash, ballad, coral, echo, sage, shimmer, verse, marin, cedar` (docs recommend marin / cedar).
- Input transcription models: `gpt-4o-mini-transcribe`, `gpt-4o-transcribe`, `gpt-transcribe`, `whisper-1`, ...
  The transcript is async and approximate.

### Events we use
Server → client (data channel JSON `type`):
- `session.created`, `session.updated`, `error` (`error.type/code/message/param`)
- `input_audio_buffer.speech_started` / `.speech_stopped` (`audio_start_ms` / `audio_end_ms`, `item_id`)
- `conversation.item.input_audio_transcription.delta` / `.completed` (`transcript`) / `.failed`
- `response.created`, `response.done` (`response.status`: completed|cancelled|failed|incomplete,
  `status_details.reason`: turn_detected|client_cancelled|..., `response.usage` with `input_token_details` /
  `output_token_details` split into `audio_tokens` / `text_tokens` / `cached_tokens`)
- `response.output_audio_transcript.delta` / `.done` (`transcript`)
- `response.function_call_arguments.done` (`name`, `call_id`, `arguments` JSON string)
- `output_audio_buffer.started` / `.stopped` / `.cleared` (WebRTC only, `response_id`)
- `conversation.item.truncated`

Client → server:
- `session.update`, `response.create`, `response.cancel`
- `conversation.item.create` with `{ type: "function_call_output", call_id, output: "<json string>" }`, then `response.create`
- `conversation.item.create` with `{ type: "message", role: "user", content: [{ type: "input_text", text }] }` (typed input)
- `conversation.item.truncate { item_id, content_index: 0, audio_end_ms }`
- `input_audio_buffer.clear` / `.commit`, `output_audio_buffer.clear` (WebRTC)

### Barge-in
With `interrupt_response: true` the server cancels the running response when VAD hears speech
(`response.done` status `cancelled`, reason `turn_detected`; WebRTC also sends `output_audio_buffer.cleared`).
Whether the server truncates the assistant item automatically over WebRTC is **not documented**, so we send
`conversation.item.truncate` ourselves with the milliseconds actually played.

Push-to-talk over WebRTC: on press `input_audio_buffer.clear` (+ `response.cancel` / `output_audio_buffer.clear`
if the patient is talking); on release `input_audio_buffer.commit` then `response.create`.

## Text API (text mode, gate, ledger, harness)

- Responses API: `POST /v1/responses` with `text: { format: { type: "json_schema", name, schema, strict: true } }`.
  Read `response.output_text` (SDK) or `output[].content[]` items of `type: "output_text"`; refusals are `type: "refusal"`.
- SDK helper: `zodTextFormat(schema, name)` from `openai/helpers/zod` + `client.responses.parse()` → `output_parsed`.
  Supports zod v3 and v4. `openai` npm is v7.x and needs Node ≥ 22.
- Strict schemas: root must be an object, every property required (use `.nullable()` instead of `.optional()`),
  `additionalProperties: false`, no `allOf`/`not`/`if`.
- Reasoning models: `reasoning: { effort }`. Supported values vary per model:
  `gpt-6-luna` supports `none|low|medium|high|xhigh|max` (no `minimal`); gpt-5 family uses `minimal`.
  `none` is recommended for classification and voice-style low-latency calls.
  Temperature support on reasoning models is unconfirmed, so we do not send it.
- Usage: `usage.input_tokens`, `usage.input_tokens_details.cached_tokens`, `usage.output_tokens`,
  `usage.output_tokens_details.reasoning_tokens`.

## Model choice

| Use | Default | Why | Price per 1M (in / cached / out) |
|---|---|---|---|
| Gate, patient text, ledger, harness | `gpt-6-luna`, effort `none` | cheapest and lowest-latency current model | $0.10 / $0.01 / $0.50 |
| Fallback text models (auto-picked if luna is not on the key) | `gpt-5-nano` (effort `minimal`), `gpt-4.1-mini`, `gpt-4o-mini` | | $0.05/–/$0.40, $0.40/–/$1.60, $0.15/–/$0.60 |
| Voice (demo) | `gpt-realtime-2.1` | best voice quality | audio $32 / $0.40 / $64; text $4 / $0.40 / $24 |
| Voice (rehearsals) | `gpt-realtime-2.1-mini` | about 1/3 of the audio price | audio $10 / $0.30 / $20; text $0.60 / $0.06 / $2.40 |
| Input transcription | `gpt-transcribe` with a case prompt and keywords (names, history words) | most accurate; `gpt-4o-*-transcribe` are deprecated | see pricing page |

The server lists `/v1/models` at start-up and picks the first available text model from the preference list,
so it still works if the capped key does not allow `gpt-6-luna`. Override with `OPENAI_TEXT_MODEL` and
`OPENAI_REALTIME_MODEL` in `.env`.

## Not used on purpose
- GPT-Live (`POST /v1/live/sessions`, `gpt-live-1.1`) is a separate product; `gpt-realtime-2.1` does not support it.
- Beta-era `gpt-4o-realtime-preview*` models and `response.audio_transcript.*` event names.
