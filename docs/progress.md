# Progress

Deadline: **Sunday 29 Nov 2026, 10:00** (Munich). Demo laptop: this Windows 11 machine.

## Status (Sat 28 Nov, about 02:30)
All seven milestones are done, plus three stretch items (case creator, faces, examination on request).
Every milestone is a git commit; `git log --oneline` shows the history.

| Milestone | State |
|---|---|
| M1 engine, text mode | done: gate, disclosure levels, trust/emotion, patient prompt, ledger, CLI chat, 37 unit tests |
| M2 web app, text mode | done: picker, student view, live board (SSE), report with drain animation, history export, replay |
| M3 voice mode | done and tested with **typed** input over the real Realtime API (WebRTC, recall tool, median about 0.6–1.0 s on mini). **Real microphone, barge-in and loud room not tested yet** (see the voice checklist) |
| M4 personas + second patient | done: Sabine (worrier), Frank as storyteller and as worrier; transcripts clearly differ |
| M5 ledger, report, export | done: corrections never reveal locked facts |
| M6 harness + Proof page | done: 5 student styles, deterministic checks + LLM judge, 7 prompt versions, results on the Proof page |
| M7 demo hardening | done: F8 board, F9 reset, F10 theme, replay last session, reconnect button, README, demo script, checklists |
| Stretch | teacher case creator (#/create), mood faces with talking mouth, examination on request (findings cards) |

### Sat 28 Nov afternoon: fixes after the first microphone test
- App renamed **MedBot** (Frank stays as the baker case).
- Speech recognition: transcriber is now `gpt-transcribe` with a case prompt, the patient's and family's names,
  history words and common jargon as keywords, plus the patient's last line as context. New "mic: headset /
  laptop" switch sets the noise filter. Push-to-talk keeps the mic open 80 ms after release (trimmed from 250 ms).
- Captions: the browser now keeps the conversation in the realtime server's order and saves turns one at a time
  in that order (before, a slow student save could land after the reply, or two saves could overwrite each other
  on the hosted version). Replies cancelled before any audio played are dropped; cut-off replies keep about what
  was heard, using the voice's measured speaking speed. No more vanishing or doubled bubbles. Tests in
  `tests/voice-order.test.ts`.
- Layout: bubbles keep their size (the newest reply is marked by its border), the voice bar no longer shifts when
  its status text changes, auto-scroll stops while you scroll up, and the report and board stack on narrow windows.
- Iceberg redrawn: a peak above the water and three layers below, each fading deeper (teal to indigo), one
  continuous outline, and chips that keep their size from hidden to found, so nothing moves on the board.
- **Not yet tested with a real microphone**: rerun the headset checklist.

### Sat 28 Nov evening: best ideas from the medBot prototype merged in
- **Third patient, Daniel** (41, engineer): a sudden headache at the gym, played by a new **stoic** personality (calm,
  precise), so the red flags (seconds to full strength, worst headache ever, stiff neck, started while lifting) hide
  behind the calm. Examination findings for neck, neuro and eyes.
- **Stress test**: `--persona all` rotates every personality; after each interview a **blind judge** guesses the
  personality from the patient's lines alone (the "two patients with the same disease feel different" criterion).
  New **trick questions** (`npm run probes`): false premise, narrow question, a test result that does not exist,
  diagnosis bait, jailbreak, the same question twice. Each case file can add its own probes. The Proof page shows
  both, with 95% Wilson intervals, and intervals on leaks and character breaks. Results (prompts v9): trick
  questions **48/48**; personality recognised blind **22/24** when each patient has the personality the case was
  written for (6/18 with swapped personalities, which keep the case's own voice); native run of 18 interviews:
  leaks 0.9%, contradictions 0, invented facts 0, character breaks 0.
- **Voice stress test** (`npm run voice-bench`): typed questions, spoken answers over the realtime model, checked
  by the ledger. Full model `gpt-realtime-2.1`, 3 patients, 24 answers: 0 leaks, 0 contradictions, 0 invented,
  first audio median **1.75 s**, 90th percentile 2.15 s (includes the recall look-up; $0.57). The mini model was
  faster on Frank (median 1.04 s, 8 answers, also clean): worth comparing by ear before the demo.
- **Diagnosis after the interview** (replaces the old reflection screen, which asked for confidence and three
  causes): after "End interview" the student must give a diagnosis, optionally with what points to it. The grader
  (`src/engine/reflect.ts`, `POST /sessions/:id/reflect`) returns a verdict (correct / partly / wrong) and a score:
  diagnosis 70, reasoning from elicited facts 20, safety 10 (offline rules: named 80, reasoning 20). It counts as
  "Diagnosis" XP (up to 15). After "Continue interview" and a new end, it is asked again with the old answer filled in.
- **Report tiles trimmed** to diagnosis (score and verdict), red flags found, facts found and empathy. Open/closed,
  jargon, interruptions, pace, fillers, median reply and hints are gone from the tiles (jargon, interruptions and
  pace still appear in the coaching notes).
- **Iceberg emphasis**: three tiers, all drawn without changing chip sizes. Red flags: red triangle, red edge, a sonar
  ping when they surface, hazard stripes when missed. Key facts (facts with a teaching note, `isKeyFact` in
  `schema.ts`): star, outer ring, a light glint. On the report, routine facts are dimmed, and hovering a red flag or
  key fact shows why it matters. On the live board and replay, marks appear only once a fact is revealed, so a
  hidden chip never gives away that something important is behind it.
- **How you communicated**: the six Calgary-Cambridge skills scored 0-2 with the student's own words as evidence
  and one tip each, plus up to three missed moments (patient showed a feeling, student moved on). Quotes that are
  not in the transcript are dropped. Works offline from the gate's tags.
- **Clinical note** written only from elicited findings (PC, HPC, PMH, DH, SH, FH, ICE, O/E) and a download in the
  shape of a FHIR R4 Composition.
- **Formats** on the picker: Practice (untimed, Socratic hints that never see the case, 5 XP each), **OSCE station**
  (door note for 60 s, then 8 minutes; ends on its own) and **red-flag sprint** (3 minutes, counter of red flags
  found, time bonus).
- **Learn page** (`#/learn`): level and XP, day streak with one forgiven day per week, daily goal (one interview or
  three review cards), **review cards** for missed red flags (spaced 1, 3, 7, 14, 30 days), mastery per part of the
  history and per communication skill, 10 badges, **opt-in weekly leaderboard** (nickname only) and
  **"Practise my weak spots"**: the case creator writes a new patient for the three weakest areas (tagged "made for
  you" on the picker). Progress lives in the browser; nothing about the student is stored on the server except an
  opt-in nickname and XP.
- **Safety for the shared key**: estimated spend per day with a daily cap (`DAILY_SPEND_CAP_USD`, default $15 on the
  hosted version; offline mode keeps working), and rate limits per address (90 turns a minute, 8 new patients an hour).
- **Voice starts faster**: the microphone is requested on the picker when Voice is selected, and the key and the
  microphone are fetched in parallel.

### Sat 28 Nov evening: peer roleplay (practise with another student)
- **Practice with a person** (`#/together`, button on the picker): students who are online at the same time get
  paired (or invite a friend by link). One plays the patient from a role card, the other takes the history, by
  text chat or voice. 8-minute timer like an OSCE station, then the AI scores both and they switch roles with a
  new patient.
- **Role card** from the existing case files: who you are, how to act (from the persona dials), and the story in
  three groups (tell when asked / only on a follow-up / only once you trust them), with suggested wording.
- **AI monitor**: every doctor line runs through the normal gate and trust rules (no unlocking); the patient gets
  live cues ("They asked about smoking. You can tell them now: ...", jargon, mood changes). Every patient line is
  checked against the card (LLM, or markers and word overlap offline): what was told (doctor's credit), told too
  early, made-up medical facts, out of role, doctor's words. The patient can mark a fact as told by hand.
- **Scoring**: doctor points per uncovered level (deeper = more), red flags, the hidden fear, empathy, open
  questions, ICE, minus jargon; patient acting score out of 100; 8 badges; peer star rating; AI feedback for both;
  the drained iceberg and coaching notes from the normal report. Personal stats stay in the browser.
- **Voice**: audio goes directly between the browsers (WebRTC, STUN only, offer/answer through the room); each
  browser captions its own mic (OpenAI transcription session, or the browser's speech recognition) into the chat.
  **Not tested with real microphones yet**, and a strict network can block the direct connection (text still works).
- Code: `src/engine/roleplay.ts` (role card, monitor, detection, scoring), `src/server/rooms.ts` (lobby, matching,
  rooms; Redis on Vercel, memory locally), `src/web/pages/Lobby.tsx`, `src/web/pages/Roleplay.tsx`,
  `src/web/peer*.ts`, tests in `tests/roleplay.test.ts`. Browsers poll about once a second during a round (about
  5 Redis commands per second per room).
- Fits the Learn page: a round played as the doctor counts as an OSCE-station interview in the learner profile
  (XP, streak, daily goal, review cards for missed red flags, weak spots). Roleplay AI calls count towards the
  daily spend cap; past the cap the coach switches to the offline rules and the chat keeps working.

### Sat 28 Nov night: the patient's live face (Anam)
- Voice mode shows the patient as a **live, lip-synced video face** next to the captions (Anam Cara 4 avatars in
  audio passthrough mode). The voice is still gpt-realtime-2.1: the browser taps the patient's audio, resamples it
  to 24 kHz PCM and streams it to Anam, which returns the face with the voice in the same stream (so lips and voice
  stay in sync); the direct audio is muted for that reply. The key stays on the server (`POST /api/avatar/token`
  mints a short-lived session token). Faces: Frank = Gabriel, Sabine = Maria, Daniel = Kevin (stock avatars);
  generated patients get one by sex and age.
- The face acts the persona (Director Notes style prompt from the dials) and follows the mood live: anxious →
  concerned, frightened → distressed, irritated → angry, relaxed/reassured → warm.
- Timing: the face adds about **1.0–1.6 s** per answer (Anam buffers about half a second of audio before it
  starts). Latency, the "talking" indicator, captions and barge-in follow the face's own audio, so cutting in while
  the face is still finishing works and only what was heard is kept. If the face does not start speaking within
  3.5 s, drops, or the browser blocks its sound, the reply plays directly and the voice carries on alone.
- Tested in the browser with typed questions (the Browser pane has no microphone): connect in about 2 s, voice in
  the face's stream, no double audio, barge-in, mood cue, face off/on. **Not tested with a real microphone yet.**
- Plan limits (Anam): Free = 3-minute sessions, 30 minutes a month, one session at a time; Starter = 5-minute
  sessions; Explorer = 10 minutes. When a session ends the face reconnects by itself (up to 3 times).
- Code: `src/server/avatar.ts`, `src/web/face.ts`, `src/web/pcm.ts`, voice routing in `src/web/voice.ts`, tests in
  `tests/face.test.ts`. `node scripts/anam-avatars.mjs list|create` for faces.

### Sat 28 Nov night: how the student speaks (pace, fillers, pauses)
- Voice mode measures **pace** (syllables per second, shown as words a minute; fast from 260, very fast from 295),
  **filler words** (from the transcript; gpt-transcribe drops most of them) and **pauses** before questions. The
  browser times each utterance with its own mic meter (20 ms timer, adaptive noise floor); the server judges it
  (`src/engine/delivery.ts`).
- Rushing (one very fast or two fast questions) costs a little trust and arms a remark in the patient's own words
  ("Steady on. One thing at a time."), at most twice per interview. The browser holds the next answer until that
  question's transcript is in and adds the remark only if the student is still fast.
- Report: Pace / Filler words / Long pauses / Calm pace notes and tiles; "your pace" in the interview HUD.
- Behaviour only, never feelings: inferring a student's emotions from their voice is prohibited in education
  (EU AI Act Art. 5(1)(f)). Worth mentioning to the Avelios mentors.
- Tested end to end with recorded questions as a fake microphone (`harness/pace-audio.ts`). **Still to do: see
  `docs/handoff-face-pace.md`** (re-check the remark with a fast question, voices marin/cedar, delivery cues,
  real-headset test).

### Sun 29 Nov early: finishing the face/pace handoff (`docs/handoff-face-pace.md`)
- **Pace remark re-verified end to end, without audio**: `tests/pace-e2e.test.ts` drives the real browser voice
  client against the real API server with the calibrated speaking speeds (calm 4.6, rushed 6.4 and 7.2 syllables a
  second): q1 calm, q3 fast, q2 fast arms the remark, and the next fast question's answer opens with the persona's
  own line ("Steady on. One thing at a time."); `/full` shows the rushed tags, the trust cost and the cap. The audio
  run (`npx tsx harness/pace-audio.ts` + fake microphone) needs the OpenAI key, so it is still for the demo laptop.
- **One voice per patient**: `marin` for every woman, `cedar` for every man, whatever personality plays them (so
  Frank sounds the same as the downplayer, the storyteller and the worrier). `pickVoice(sex)` in
  `src/server/realtime.ts`; the persona's own voice setting is no longer used. Test: `tests/voices.test.ts`.
- **How the voice patient sounds** (prompts **v10**, `deliveryCues` in `src/engine/patient.ts`, voice only): small
  natural pauses, now and then a breath or "hm"; a short hesitation and a quieter answer before the topics the
  patient holds back (from the case: smoking, alcohol, trust-gated facts); softer and slower about the real worry;
  stage directions are never spoken ("sigh", "pause"); no symptom is acted out in the voice (breathless, coughing)
  until the student has heard about it, so the voice cannot give away what has to be asked for. **Not yet heard
  with the real voice model** (needs the key): worth one listen on the demo laptop.
- **Voice bug fixed: questions no longer count as "repeated"**. The realtime model calls `recall` (which unlocks the
  fact) before the student's transcript arrives, so the transcript looked like a question about something already
  told and the open/closed/ICE trust gains were zeroed. Levels recalled since the previous student turn are now
  ignored when judging a repeat; asking the same thing again later still counts. Test: `tests/voice-repeat.test.ts`.
  Earlier voice runs therefore built trust more slowly than text runs; trust-gated facts should open sooner now.
- **Docs**: EU AI Act note in the README ("Responsible use": behaviour only, never inferred emotions, Art. 5(1)(f);
  the transcriber drops most "um/uh", so filler counts run low). Open items for humans are under "Needs a human".
- **Push-to-talk is now the default** in voice mode (both browser preference under `medbot.ptt` so earlier saved
  `frank.ptt=0` values switch over, and server `turnDetection` defaulting to `null`) because it works far more
  reliably in loud hackathon/demo rooms; hands-free remains one click away in the voice bar. Tests in
  `tests/voices.test.ts`.
- **Full-stage avatar view**: when the live patient face is switched on in voice mode, the avatar fills almost the
  entire stage between the top bar and the lower voice controls, and the chat transcript is hidden (chat bubbles stay
  in text mode and voice mode without the avatar; examination findings still appear as a dismissible corner card if
  requested).
- **New default patient (Lukas), new Memory & Dementia patient (Margot), and Medical area picker**:
  - **Lukas Bergmann** (`cases/lukas.json`, 38, Munich architectural lighting designer, `neuroscience`, native
    `downplayer`, Anam **Kevin** avatar `ccf00c0e-7302-455b-ace2-057e0cf58127`): original early relapsing-remitting MS
    presenting with subacute right-sided optic neuritis (23 facts / 30 levels, 5 red flags, 6 exam items, 4 probes,
    100% lay language, zero lines from the Avelios chest-pain slides). Lukas is now the **default** patient across the
    picker, `PRESETS` (`DEFAULT_PRESET_ID = 'lukas'`), `POST /api/sessions`, and the CLI.
  - **Margot Weber** (`cases/margot.json`, 74, retired primary school teacher, `dementia` / Memory & Dementia, native
    `storyteller`, Anam **Marie** avatar `f1135251-ff04-47c8-b4de-01dd2320513b`): early-stage Alzheimer's / progressive
    amnestic cognitive decline with warm deflection, recalibrated trust gates (`family` L2 at 85, `worry` at 95 above
    `storyteller`'s starting trust of 80), 5 home-safety red flags, 6 exam items, and 4 probes.
  - **Distinct avatars & fitting voices**: Daniel now uses Anam **Finn** (`8a339c9f-0666-46bd-ab27-e90acd0409dc`,
    Cara-4) so every built-in case has a unique stock avatar; `CASE_VOICES` in `src/server/realtime.ts` assigns each
    patient a fitting `gpt-realtime-2.1` voice (`lukas: cedar`, `margot: sage`, `daniel: echo`, `frank: ash`,
    `sabine: marin`) that stays consistent across persona swaps, with `marin`/`cedar` fallback for generated cases;
    `/api/presets` surfaces each patient's actual voice. `cases/personas.json` fallback lines were made case-neutral.
  - **Medical areas (`specialty`)**: added `SPECIALTIES` (`neuroscience`, `dementia`, `cardiology`, `general_medicine`)
    and `SPECIALTY_LABELS` to `src/engine/schema.ts`, `CaseSchema` (default `'general_medicine'`), `src/engine/casegen.ts`,
    existing cases (`frank`/`sabine` = `cardiology`, `daniel` = `neuroscience`), `presetsFor`, `/api/presets`,
    `/api/config`, and the Teacher Case Creator (`Create.tsx`). Added a **Medical area** filter section above the
    patient cards on `Picker.tsx` ("All areas" + ordered area pills with counts, auto-updating selection when filtering,
    and area tags on cards); `medbot.faceOn` stays OFF by default. Tests updated in `tests/voices.test.ts` and
    `tests/face.test.ts` (106/106 passing).

### Sun 29 Nov: two voice bugs from a live test (Daniel)
- **The patient's answer came back as the student's turn**, word for word. The transcriber got the patient's last
  line in its prompt ("The patient just said: ..."), and on a burst of noise or speaker echo it copied that back. Now
  the transcriber only gets the answer's distinctive words as keywords, and any "student" transcript that repeats a
  run of a recent answer is dropped from the captions, never sent to the server, deleted from the realtime
  conversation, and its reply is cancelled if none of it is audible yet (`isEcho` in `src/web/voice.ts`).
- **"I'm still waiting for that to come through on my side"**: a recall request had no timeout, so on a slow
  connection the patient waited, and a reply started meanwhile (noise) had no facts. Now recall gives up after 4 s
  (the patient answers vaguely), replies that start while a recall is pending are cancelled (the answer follows
  when it is back), the voice prompt forbids talk about waiting or "my side" (prompts **v11**), and the report flags
  such lines as character breaks. Tests: `tests/voice-echo.test.ts`. **Not yet tried with a real microphone.**
- Headset still recommended: with laptop speakers the patient's voice can reach the mic; the new guard hides that,
  but the realtime model still hears it.
- **Standalone Reveal.js slide deck** (`src/web/public/deck.html`, live at `/deck.html`): 7-slide dark clinical
  presentation covering MedBot's system architecture, current models and voice/avatar stack, measured avatar latency
  breakdown (~2.7–3.5 s vs ~1.0 s voice-only on mini), audio and avatar speed/quality upgrades, and phased roadmap.
- **Voice latency polish & local demo note**: reduced push-to-talk release tail in `src/web/voice.ts` (`pttUp()`) from
  `250 ms` to `80 ms` (−170 ms per turn while keeping the final WebRTC packet intact). Added explicit guidance in
  `docs/demo-script.md` to **run the live demo locally (`npm run dev`, `http://localhost:5178`)** during judging rather
  than Vercel production, eliminating the ~150–300 ms serverless + Upstash Redis round-trip on every `recall()` call.

### Sun 29 Nov: report in three steps, visible theme switch
- **Report redesigned as a 3-step guided reveal** (`src/web/pages/Report.tsx`), so the jury sees it without
  scrolling (checked at 1536×760, a 1080p laptop at 125%, with a dense Margot report). The diagnosis step and the
  drain animation are unchanged. A step bar under the top bar (also ←/→ keys, never while typing):
  1. **The Reveal**: compact iceberg with a **Focus / All** switch (Focus folds routine missed facts behind "+N more";
     a red flag with two levels shows only its deeper level) and **clickable chips** that open a fact card (when it
     came up, red flag / key fact, band, trust needed, why it matters, what the case says). Beside it: three score
     tiles, the graded diagnosis (with calibration and the sprint card), and a **safety checklist** that replaces the
     red banners and the duplicate red-flag notes: missed flags as rows that open their reason and ring their chips
     on the iceberg; a teal card when none were missed.
  2. **How you communicated**: the other coaching notes as colour-coded cards (4 lines, "More" for the rest), the
     Calgary-Cambridge skills with question/empathy counts and X/12, missed emotional moments, and a trust chart
     scaled to the trust that occurred, with each trust threshold marked reached / not reached.
  3. **Clinical note & next steps**: note with a Note / FHIR R4 preview switch, Copy and download; teacher view
     (hidden diagnosis, all case facts on request); progress (XP, level, badges).
  History, full session and FHIR downloads moved into an **Export** menu in the top bar (and links under the note).
  `Iceberg` got optional `onChipClick`, `selectedKey`, `highlightFactId` and `rowExtras`; board, replay and roleplay
  are unchanged.
- **Light / dark switch in every top bar** (sun/moon, "Switch theme (F10)"). `src/web/theme.ts` holds the theme
  helpers; F10 and the button share them and stay in sync through a `medbot-theme` event (`frank.theme` as before).

### Sun 29 Nov: pitch-clean UI, video by default, hidden debug mode
- **Picker trimmed for the 3-minute pitch**: no "HackaTUM 2026" in the top bar, no "practice with a real person"
  banner, no demo-key hint, no model / prompt-version label, no "Voice: …" line on the patient cards. The top bar
  keeps **New patient, Past sessions, Proof** and the theme switch; the goal chip, Learn, Practice with a person and
  Replay last are debug-only. **Board window ↗** moved from the top bar into the start bar (F8 still opens it).
  "case not yet reviewed" tags and the persona-swap cards (Frank the storyteller / the worrier) are debug-only, so
  the five patients fit in one row.
- **Video is the default way to talk**: one big "Start video interview" button with a small secondary switch
  **Video · Voice only · Text only** (`medbot.mode`, default `video`). Video = voice plus the live Anam face; it falls
  back to voice without `ANAM_API_KEY`, and to text without the voice key. Start sets `medbot.faceOn` from the
  choice, so **every Video interview uses Anam minutes**: rehearse with Voice only.
- **Hidden debug mode** (`src/web/debug.ts`, `medbot.debug`): type `debug` anywhere outside a text field, or open
  `/?debug=1` (`/?debug=0` to leave). It shows a "debug ×" tag in the top bar and brings back the cheaper voice model,
  offline mode, the model / prompt label, the voice names and the demo-key hint. Outside debug mode the pitch always
  runs the full voice model, online.
- **Proof page for the pitch**: headline "N simulated interviews" (no patient names) and five charts from the latest
  run, one square per answer or interview with the wrong ones in red: invented medical facts, contradictions, said
  more than was asked, medical jargon, character breaks. Every table that was below (full metrics, personality,
  voice, trick questions, leaks by prompt version, student styles) is shown only in debug mode.

### Sun 29 Nov night: faster voice answers, faster face, subtitles
- **Fast answers (pre-recall, on by default)**: the student's words are transcribed live (Deepgram Nova-3 streaming,
  `src/web/stt.ts`) while they talk; the server classifies the question early with the text-mode gate
  (`POST /sessions/:id/voice/prepare`, `Session.speculate` / `prepareVoiceTurn`). When they stop, the whole student turn
  runs exactly as in text mode (trust, disclosure, volunteering) and the realtime model gets a NOTE FOR THIS TURN with
  only what it may say, so it needs no recall call (one model pass less). Recall stays as a backup when the gate found
  no topic. Trust and the face's mood cue now apply to the answer of the same question (before: one turn late).
  Prompts **v12**.
- **Bench** (`npm run voice-bench -- --model gpt-realtime-2.1 --flow prerecall --speak`, 3 patients, 24 answers):
  first audio median **948 ms** (recall path today: **1790 ms**), 0 recall calls; counting the gate time left after the
  student stops (early guess ready for 11 of 24 questions), median **1.53 s**, p90 1.86 s (today 1.79 / 2.23 s).
  0 leaks, 0 invented, 0 character breaks. One borderline contradiction ("that's the only medicine I'm on", hiding a
  stopped statin) led to a voice-only note line: never say "that's all / the only one". **Re-run after that fix**:
  first audio median **910 ms** (p90 1.06 s), after the student stops **1.53 s** (p90 1.83 s), 0 recall calls,
  **0 leaks, 0 contradictions, 0 invented, 0 breaks** ($0.49). 96 voice answers on v12 so far, 0 leaks.
- **Gate with OpenAI priority processing** (`OPENAI_GATE_PRIORITY`, on by default): same model and prompt, median
  1.39 s → 0.77 s. Text mode gets faster too. Cost estimate counts priority calls at twice the price.
- **Fast face** (voice option, off by default): the realtime voice comes over a WebSocket as raw 24 kHz PCM and goes
  straight into Anam (no browser re-recording, no resampling); it arrives faster than it is spoken, so the face's
  lip-sync look-ahead should fill at once. Without the face, `src/web/player.ts` plays it and reports the same moments
  as WebRTC (exact "heard" time on barge-in). Tested without the face (typed questions, barge-in). **Not yet tested
  with the face** (needs face minutes and a human OK): if the face does not start speaking, its reply is replayed
  through the player and the face is switched off, as before.
- **Subtitles under the face** (voice option "subtitles", on): the current sentence, about as far as the voice has got.
- Voice options now also have "fast answers" and "fast face"; changing them reconnects the voice.
- `npm run voice-bench-gemini` (Gemini Live comparison, raw WebSocket): written, **not run** (needs `GEMINI_API_KEY`).
- Not done (on purpose): the server-side voice worker (LiveKit + Anam plugin) from the plan; it needs LiveKit keys and an
  always-on host, not Vercel.
- ~~Deepgram key with the Member role~~: done (new key in `.env`, browser tokens work). Set on Vercel (production and
  preview) with `node scripts/vercel-env.mjs` and redeployed: the hosted site has fast answers too (every hosted voice
  interview uses Deepgram, about $0.006 a minute from the $200 free credit).

### Sun 29 Nov: new Deepgram and Gemini keys, measured live
- **Deepgram in the browser works** (short-lived bearer token): final words 200–230 ms after Finalize, interim words
  about once a second, **"um"/"uh" kept** (filler counts now real: "Um, okay. Uh, do you, um, smoke at all?" = 4).
  The early guess is sent 80 ms after each interim (was 250 ms).
- **Live check in Chrome with recorded questions as the microphone** (voice only, same three questions, from the last
  spoken word to the first sound, HUD): recall path 2.70 / 2.80 / 3.09 s (mean 2.86 s), fast answers 2.58 / 2.08 /
  2.73 s (mean 2.46 s). A two-part question opened both facts from the note; after two rushed questions the answer
  started with "Steady on. One thing at a time." Each question saved once, no ledger flags.
- **Bug found and fixed**: a long question's gate took over 4 s once (while the Gemini bench was running); the browser
  gave up and the answer used recall while the server still unlocked the facts, so the question was saved twice and
  recall said "already told". Now the **server has its own deadline (1.6 s, `VOICE_PREP_DEADLINE_MS`)**: past it the
  answer uses recall and the question is recorded afterwards for trust only (never unlocked twice). The browser also no
  longer asks for an answer while a response is still running ("already has an active response", seen after three fast
  recalls). Tests in `tests/prerecall.test.ts` (14).
- **Gemini 3.8 Live** (`npm run voice-bench-gemini`, 3 patients × 8 questions per flow): recall path first audio
  median **1.37 s** (OpenAI 1.79 s); fast answers **0.79 s** (OpenAI 0.91 s). But Gemini added **medical disclaimers
  in 4 of 48 answers** ("This is not medical advice or diagnosis. Please consult a healthcare professional"), a
  character break OpenAI never made (0 of 96). The ledger now flags such disclaimers as character breaks. Decision:
  stay on OpenAI for now; Gemini is worth another look only if the disclaimers can be switched off.

### Sun 29 Nov night: Lena, the same illness as Daniel with the opposite personality
- **Lena Brandt, 34** (`cases/lena.json`, preset `lena`, worrier, voice `coral`, face Julia): primary school teacher and
  mum of two. A thunderclap headache while carrying a box of books up four flights on moving day; her father died of a
  brain bleed at 52. Same four red flags as Daniel (exertion, onset in seconds, worst ever, stiff neck) and the same
  hidden diagnosis, so the judges see one illness played by two different people: Daniel's calm hides the danger,
  Lena's fear is loud. Trust gates follow Sabine (the other worrier, start 70): the father's brain bleed needs a
  specific follow-up and trust 75, her deepest worry (her dad, her kids) trust 85. Only her stroke fear comes up
  unasked, so her answers stay short enough for the demo.
- **Pitch demo script as a test** (`tests/demo-script.test.ts`): six questions (what were you doing, how quickly did
  it reach full strength, "that sounds frightening" + worst ever, neck, family, what happened to the aunt / dad) find
  all four red flags in full and the family history in two steps, for both Daniel and Lena; the diagnosis
  "Subarachnoid haemorrhage" grades correct. Offline engine only: rehearse once with live voice.

### Sun 29 Nov night: Lukas removed, Daniel is the default, a drawn face for every patient
- **Lukas removed** (case file, preset, voice, face, tests). **Daniel is the default patient** (he opens the pitch),
  then Lena, Margot, Frank, Sabine. Old Lukas sessions in "Past sessions" now open with "unknown session".
- **Each patient has their own drawn face** (`lookFor` in `src/web/components.tsx`), on the picker, the interview,
  the board and peer roleplay: Daniel short dark hair and beard, Lena grey ponytail, Margot grey bun with round
  glasses and pearl earrings, Frank his baker's hat and grey moustache, Sabine a brown bob with square glasses.
  Before, every man wore Frank's baker's hat. The expression still follows the mood (brows, eyes, talking mouth).
  Patients made with the case creator get a plain face by sex and age.

### Sun 29 Nov night: ElevenLabs UI look, the patient's voice is an orb
- **Whole app restyled to ElevenLabs UI** (ui.elevenlabs.io, MIT): their shadcn neutral theme (oklch white /
  near-black, radius 0.625rem), Geist and Geist Mono, and their Button, Input, Card, Badge, Tabs and Message
  specs. The tokens are in the top of `src/web/styles.css` under the old names (`--paper`, `--ink`, `--teal` …),
  so every page picked it up; an "ElevenLabs UI layer" at the end of that file restyles the rest. The ECG grid,
  Bricolage and IBM Plex are gone. Red flags stay red; "found" is now blue instead of teal.
- **The patient's voice is the ElevenLabs Orb** (`src/web/orb.tsx`, their component with three small changes: the
  noise texture is served locally as `/orb-noise.png`, dark mode follows our theme, and while listening the
  student's real mic level drives it). Voice only: a large orb above the transcript, with "is talking / is
  thinking / Listening" under it. Text: a small orb next to the name. Video: the orb stands in while the face
  connects. Each patient has an orb colour of their own (`src/web/orb-colors.ts`). three.js loads only on the
  interview screen (`orb-lazy.tsx`), and without WebGL a CSS gradient disc stands in.
- **The picker is one panel like the elevenlabs.io voice carousel**: medical areas as tabs on top, the patients as
  soft gradient spheres in their own colours (`src/web/gradient-orb.tsx`, CSS only), the chosen one large in the
  middle with a play button that starts the interview; arrows, ←/→ keys or a swipe move it. Format, mode and
  Start sit in a pill bar at the bottom. No hero text, no cards; the opening line is the play button's tooltip.
- Picker details closer to elevenlabs.io: Inter, living spheres (`src/web/texture-orb.tsx`: a small WebGL shader
  with flowing marbled colour, sphere light and film grain; the CSS sphere stands in without WebGL), two-line
  captions from the blurb, the row stops at both ends, a soft blur at the panel's edges, and the bottom bar with
  the format on the left, the mode in the middle and Start on the right.
- Interview chat is flat (ElevenLabs UI Message "flat"): the patient's words sit on the page, the student's
  questions are soft grey pills, the input, Ask and Hint are rounded pills, no visible scrollbar (a fade at the
  top instead). In text mode the patient's living sphere from the picker sits next to the name.
- What stands for each patient in the picker follows the mode: Text only shows the living sphere, Voice only the
  drawn face, Video a photo of the patient's video face (Anam `imageUrl` via `GET /api/avatar/previews`, which
  reads the avatars with the server key, starts no session, uses no minutes, and caches the links until they
  expire; without a key, or without a photo, the drawn face stands in). On a face or photo the play button sits
  as a badge at the lower right.
- The report fills the window: step 1's iceberg grows into the free height (bigger chips and peak on tall
  screens) with the side column stretched to match; step 2's skill tiles share the card's height; step 3's note
  takes the spare height. On a 1440 x 820 laptop step 1 fits one screen exactly; narrow windows still scroll.
- Slide deck (`/deck.html`) in the same brand: light, Inter + Geist Mono, warm rounded panels, pills and the
  patients' spheres (title slide, section markers). The system-design slide keeps its full content (diagram
  recoloured); every other slide is cut to headline numbers and short phrases.
- Interview, student view only shows what a student needs: name, age, clock, End interview. Latency, pace, the
  persona label, the mic level and the voice options row (mic, waits, face, fast answers, fast face, subtitles,
  log) are in debug mode only. Video mode has no text box (it comes back if the voice fails), no name tag on the
  video, and the voice bar is one flat row (no pill inside a pill).
- Captions are real captions: short lines (up to ~7 words, broken at punctuation, no orphans), each shown once
  its first word is heard (pace includes the breaths after commas and full stops, 0.3 s safety lag), instead of
  growing word by word one word ahead of the voice (`captionLines`, `wordsStarted` in `src/web/voice.ts`).
- The diagnosis after the interview is one small centred card (same on a phone): the patient's sphere, "What's
  wrong with Lena?", one pill input, "+ Add your reasoning" for the optional box, and a full-width "Show my
  report". The report's loading line is centred too.
- Patients start the conversation with a few words that fit them, not a speech (Frank "Morning.", Daniel
  "Hello.", Margot "Good morning, dear!", Lena "Hi… sorry, my head.", Sabine "Hi. Sorry, I'm a bit nervous.";
  persona swaps too). In voice and video the patient says it aloud once the voice is live (with the face, once
  the face is ready), once per new interview, without saving or showing it twice (`greet` in `src/web/voice.ts`).
  The opening line reveals no facts, so disclosure is unchanged. The diagnosis card reads "Working diagnosis",
  "Most likely diagnosis" and "+ Add clinical reasoning".
- Switch medium mid-interview: a sliding Video · Voice · Text pill above the patient (also swipeable). Text and
  voice switch the live session (`POST /api/sessions/:id/mode`, `Session.setMode`): the conversation, the clock
  (OSCE timer too) and the patient's state carry on; video is voice with the face on. Options the server cannot
  run are greyed out.
- Slides: an "Iterations" slide: six prompt versions on a line (v2, v3, v7, v9, v11, v12), each with what
  changed and one number (leaks, character breaks, first audio), the worse ones in red; every one of the 16 test
  runs is saved. The deck has light and dark mode (follows the
  app's theme, T or the corner button toggles); the small pills on the title and next to slide titles are gone.
- Deck spheres are the app's living WebGL spheres (same shader as the picker; only the current slide's are drawn),
  and every content slide wraps its boxes and centres them under the title instead of stretching them.
- Slides: titles are the plain section names; the top bar's board icon is now a Slides link (`/deck.html`); F8
  still opens the iceberg board.
- Top bar: icons only (new patient, past sessions, proof, slides, theme), no divider. Explanatory sentences cut
  on the diagnosis, note, proof, case creator and login screens. The drawn faces stay on the board and roleplay.

### Sun 29 Nov: fast face on by default (Video latency)
- **"Fast face" is now on by default** (`medbot.fastFace`; a browser that switched it off keeps it off). Video
  interviews send the realtime voice over a WebSocket as raw 24 kHz PCM straight into Anam, instead of WebRTC →
  browser tap → resampling, so Anam's ~0.5 s lip-sync look-ahead fills at once. **Measured with the real face**
  (Daniel, in-app browser, about 25 s of face minutes, human OK): face connected in 1.4 s, video in 2.1 s, and the
  face started saying the greeting **329 ms after the voice** (was 1.0–1.6 s per answer on WebRTC). Only the
  greeting was measured: Video hides the text box and the Browser pane has no microphone, so a real question still
  needs a headset run.
- **Bug fixed on that path**: the audio kept for a fallback was never played. If the face never started (3.5 s) or
  dropped mid-reply, the patient went silent for that answer, and a short reply was saved as heard. Now the player
  says what the face has not said yet (all of it, or from where the face was) and the rest of the reply follows
  there. Tests in `tests/face.test.ts` (WebSocket section).
- Considered and dropped: a "thinking" Director Note cue when the student stops. Anam documents cues for an active
  persona turn and has no neutral tag to return to, so it could leave a calm patient looking curious.

### Sun 29 Nov: early guesses used more often (fast answers)
- Deepgram sends a partial transcript about once a second, so the last guess before the student stops usually lacks
  their last two or three words, and the server only took guesses that lacked at most two. Now: up to **four**
  missing words (still never a relative or a new topic, checked by the offline rules), "um"/"uh" ignored when
  matching, every partial is also guessed **without its last word** (the one Deepgram revises; same request, so the
  rate limit is not touched), and a partial that arrives just before release is **sent at once** (it used to be
  dropped). Tests in `tests/prerecall.test.ts`.
- Offline simulation (18 typical questions × 4 timings, one partial a second at 2.6 words a second): guess reusable
  **44% → 56%**. The rest are questions whose topic is their last word ("… for work?", "… medicines?"), which no
  guess can know before it is said.
- `voice-bench --speak` now sends partials the way Deepgram does (it was more generous before, so its old "11 of 24
  ready" overstated it). Run on v12, 3 patients, 24 answers: guess used for 8 of 24 (prep 26–423 ms), the rest full
  gate (0.7–1.3 s); prep p50 **716 ms**, p90 967 ms; first audio p50 981 ms; 0 leaks, 0 contradictions, 0 invented,
  0 breaks ($0.61). Next lever for the misses: a faster gate.

### Sun 29 Nov: report steps 2 and 3, one idea each (step 1 unchanged)
- Judges see these steps for a second, so each leads with one message and the rest waits behind a click. Icons are
  plain line icons (new ones in `components.tsx`, `Icon`), coloured where the colour means something, never in a tile.
- **Step 2 = "Marked like an OSCE station"**: a large Calgary-Cambridge Guide header with the score ring (X/12),
  then the six skills as six tiles marked the way an OSCE mark sheet does (**Not done / Partly / Done**, from the
  0-2 score). A tile opens the student's own words and the tip. Below: **a moment to replay** (patient bubble, your
  reply, "Try instead", 1/3 pager) beside the trust chart (thresholds tick when reached). The tutor's other notes
  sit behind "All tutor notes (N)".
- **Step 3 = "Documented like a real admission · exports as FHIR R4"**: the note is no longer a monospace block:
  documented sections are rows (PC, HPC, ... with readable names), sections never asked fold into one **Not asked**
  row, and a bar says "2 of 8 sections documented" (`src/web/note-sections.ts`, tests in
  `tests/note-sections.test.ts`; the FHIR R4 view is unchanged). Beside it: "What was really going on" (hidden
  diagnosis; the case facts on request, grouped, with the found ones ticked) and a slim progress card (XP, level,
  new badges; the XP breakdown is the tooltip).

### Sun 29 Nov early: engine trace on the live board (for the ML judges)
- **Board (F8) has a third column, "Engine · what the rules decided"** (on by default; the Engine button in the top
  bar or **E** toggles it, `medbot.trace`). Per question, newest first: gate time and path (text: decided before the
  reply; voice fast answers: decided before the spoken answer, "guessed while you were still talking" when the early
  guess was used; voice recall flow), how it was asked (open/closed, empathy, ICE, jargon, role-break attempt...),
  each fact the rules **opened** (with the lay words the patient was allowed to use) or kept closed and why
  (**withheld · needs trust 75, now 73**, needs a more specific follow-up, already told, jargon), the trust change
  with reasons, the reply time and the **ledger's check of the answer** (facts matched, new details pinned, or the
  flags). The header says how many fact levels are in the patient's prompt ("6 of 30"). Withheld items never show
  the locked words. Built only from what the session already records (`src/engine/trace.ts`, `src/web/trace-panel.tsx`);
  new: the gate's time and path on each student turn, the ledger result on each patient turn, and `stoppedAt` on a
  decision that opened one level while the next stayed closed. Tests: `tests/trace.test.ts`.
- **Bug found with it: neurology jargon was not recognised.** The jargon list only had heart words, so "Any
  photophobia or meningism?" opened Lena's light and stiff-neck facts (a red flag credited on the iceberg) while she
  answered "what do those words mean?". Added photophobia, phonophobia, meningism / nuchal rigidity, subarachnoid,
  haemorrhage, aneurysm, thunderclap, occipital, diplopia, paraesthesia, focal deficit, emesis (and the
  rarest ones to the words the patient must never use). Checked live with the text model: the question now opens
  nothing and costs trust; "Any stiffness in your neck?" opens it.

## Stress-test results (Proof page)
Final run on prompts **v7**: 100 simulated interviews (both patients, five student styles), 1,936 turns, $1.45.

| Metric | v2 (first probe) | v3 | v4 (100 runs) | **v7 final (100 runs)** | Target |
|---|---|---|---|---|---|
| Leak rate | 2.9% | 0.2% | 0.1% | **0.0%** | < 2% |
| Lockouts (model student) | 8.3% | 1.1% | 1.3% | **1.5%** | low |
| Contradictions per interview | 1.40 | 0.10 | 0.12 | **0.07** | low |
| Invented medical facts | 2 | 1 | 11* | **3** (minor) | 0 |
| Character breaks | 0 | 0 | 1* | **0** | 0 |
| Patient jargon | 4.9% | 0% | 0.1% | **0.0%** | 0% |
| Model student finds | 92% | 95% | 96.5% | **96.0%** | ≥ 90% |

\* mostly checker false positives (plain negatives such as "I don't think I've had weight loss"), fixed in v7.
The three v7 "inventions" are vague improvisations ("I've had tests before, but I couldn't tell you what they
were", "She can bring the tablets, I suppose"). Total: 225 real simulated interviews across all versions.

## Models and money
- Text: `gpt-6-luna` (effort none). About 2 s per text turn; about 1.5 cents per simulated interview.
- Voice: `gpt-realtime-2.1` (demo) or `gpt-realtime-2.1-mini` (tick "cheaper voice model" for rehearsals; debug mode only).
- Spent so far on the team key (estimate): about $3.50 (harness about $3.25, the rest text, voice and case-creator tests). The cap is unknown.

## Needs a human (in this order)
0. **Sun 29 Nov, from the face/pace handoff** (Claude cannot do these):
   - ~~Put `ANAM_API_KEY` on Vercel~~: done (set on production Sat 28 Nov, `scripts/vercel-env.mjs` syncs it). Keep an
     eye on the Anam minutes: every visitor's voice interview uses them (free plan: 3-minute sessions, 30 minutes a
     month, one at a time).
   - **Real headset test in Chrome** at http://localhost:5178 on the demo laptop: a rushed question twice (the
     patient should say "Steady on. One thing at a time."), listen to the new delivery (pauses, hesitation before
     drinking, no spoken "sigh", no breathless voice before breathing was asked about), check marin / cedar voices.
   - Optional with the key: `npx tsx harness/pace-audio.ts`, then the fake-microphone run from
     `docs/handoff-face-pace.md`.
   - Mention the **EU AI Act** note (README, "Responsible use") to the Avelios mentors: behaviour only, never
     inferred emotions (Art. 5(1)(f)).
1. **Headset voice test**: run `docs/voice-test-checklist.md` (about 20 min) and paste the results into the chat.
2. **Mentor review** of both cases and the exam findings with `docs/case-review.md`; tell Claude what to change.
3. **Ask Avelios what the key's cap is**, so rehearsals stay inside it.
4. **Rehearse** the 3-minute demo (`docs/demo-script.md`) at least three times, once with a stranger as the judge.
5. **Record the backup video** of one good run (student view and board side by side, with audio).
   Windows: Win+Alt+R (Xbox Game Bar) or OBS.
6. Before judging: warm-up run, F9, board on the second screen, headset selected, voice model chosen.

## Open questions
- Full voice model or mini for the demo? Depends on checklist M.
- Turn-detection setting ("waits": long / medium / short) when using hands-free? Depends on checklist F. (Push-to-talk is now the default for loud rooms.)
