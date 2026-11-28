# Handoff: patient face, pace detection, voices (for the next agent)

Paste everything below the line into your coding agent (Claude Code, Codex, Cursor) in this repository.

**Status (Sun 29 Nov, early):** items 1–6 of "What is left" are done, see `docs/progress.md` ("finishing the face/pace
handoff"). The remark was re-verified with the real voice client and server but without audio (no key on that
machine); the audio run and the real-headset test still need a human (the Anam key is on Vercel since Sat 28 Nov).

---

You are continuing work on **MedBot** (virtual patient for history-taking practice, HackaTUM 2026, deadline
**Sun 29 Nov 10:00 Munich**). Read `AGENTS.md` first and follow it exactly: `git pull --ff-only`, work on `main`,
`npm run typecheck` + `npm test` before every commit, update `docs/progress.md`, `git pull --rebase`, push after each
finished feature (every push to `main` deploys to production). On Windows call tools through node, e.g.
`node node_modules/typescript/bin/tsc --noEmit`, `node node_modules/vitest/vitest.mjs run`.

## What is already done and pushed

1. **Patient face (Anam avatar, audio passthrough)** – commit "Patient face: live lip-synced Anam avatar in voice
   mode". The voice stays gpt-realtime-2.1; the browser taps the realtime audio, resamples to 24 kHz PCM and streams it
   to Anam, which returns a lip-synced face with the voice in the same stream. Files: `src/server/avatar.ts` (faces per
   case, Director Notes style, token minting), `src/web/face.ts` (Anam SDK wrapper, output-level detection, reconnect,
   "concurrency limit" retry), `src/web/pcm.ts`, routing in `src/web/voice.ts`, UI in `src/web/pages/Interview.tsx`
   (FaceStage, "face" checkbox), tests `tests/face.test.ts`. Needs `ANAM_API_KEY` in `.env` (set on the demo laptop,
   **not** on Vercel). Verified in the browser with typed questions: face connects in ~2 s, ~1.0–1.6 s face delay,
   barge-in, mood cue ("distressed"), face on/off.
2. **Pace / filler / pause measurement + patient reaction + report** – commit "Pace detection ...". Engine:
   `src/engine/delivery.ts` (syllables per second → "words a minute" at 1.4 syllables/word; fast ≥ 260, very fast
   ≥ 295; calibrated on recorded questions: calm 199, rushed 274–309, hesitant 124). Browser measures speech time
   with a 20 ms timer meter and an adaptive noise floor (`voice.ts`, `startMeter`, `noteUtterance`) and sends
   `{speechMs, gapMs}` with each student transcript. Server (`session.ts processStudent`) marks rushing (one very fast
   or two fast questions), costs trust (−3, anxious −5, max 2× per interview), and arms a remark
   (`Session.paceRemark()`, `paceSection()` in `patient.ts`, persona lines `rushed` in `cases/personas.json`). The
   browser holds the NEXT answer until that question's transcript is in (`hold`/`release` in `voice.ts`, turn
   detection `create_response:false` while armed) and adds the remark only if that question is fast too. Report:
   "Pace", "Filler words", "Long pauses", "Calm pace" notes and two tiles (`feedback.ts`, `Report.tsx`); live
   "your pace" in the interview HUD. Tests: `tests/delivery.test.ts`.
   Verified end to end with recorded questions as a fake microphone: pace numbers match offline analysis; a slow
   question after rushing gets no remark (correct). Earlier version (without the hold) produced
   "Steady on. One thing at a time." on a fast question.

## What is left (in this order)

1. **Re-verify the remark end to end** with the hold logic: armed → next question fast → answer starts with the
   persona's `rushed` line. How: `npx tsx harness/pace-audio.ts` generates test WAVs into
   `src/web/public/test-audio/` (git-ignored). In the browser (Browser pane has no mic), on the picker page run JS that
   replaces `navigator.mediaDevices.getUserMedia` with a `MediaStreamAudioDestinationNode` stream **plus faint looped
   noise (amplitude 0.002)** – pure digital silence makes WebRTC stop sending packets and the server VAD never ends the
   turn – then start a voice interview and play `q1-calm`, `q3-fast`, `q2-fast` with ~25 s between them. Check
   `/api/sessions/<id>/full` (student `delivery`, `tags.rushed`) and the patient text. Restart the dev server after any
   server change (`npm run dev` has no watch mode).
2. **Voices**: use `marin` (female) / `cedar` (male) for every patient, one voice per patient regardless of persona
   (`pickVoice`/`voiceFor` in `src/server/realtime.ts`, presets in `src/server/api.ts`). Today storyteller=ash,
   stoic=echo, male worrier=verse, female storyteller=coral.
3. **Delivery cues in the voice prompt** (`buildInstructions`, voice branch in `src/engine/patient.ts`): sound like a
   real patient – natural pauses, a breath or "hm" before answering, small hesitation before embarrassing/worrying
   topics, softer when talking about fears; never say "sigh"/"pause" aloud; never act symptoms not yet told (the model
   only knows facts via `recall`, so do not leak them through the cues).
4. **Docs**: in `docs/progress.md` add the EU AI Act point: we measure behaviour (pace, fillers, pauses,
   interruptions), never infer emotions (Art. 5(1)(f) prohibits emotion recognition in education) – raise with the
   Avelios mentors.
5. **Known limitation / possible fix**: gpt-transcribe drops most "um/uh" even with the verbatim prompt, so filler
   counts are low (the tile says so).
6. **Pre-existing voice-mode bug (separate commit)**: in voice mode the realtime model calls `recall` (which unlocks
   the fact) before our server classifies the student's transcript, so `processStudent` sees every question as
   "repeated" and open/closed/ICE trust gains are zeroed. Fix: when judging `repeated` in voice mode, ignore levels
   revealed via `recall` since the previous student turn.
7. **Human decisions** (ask, do not do): put `ANAM_API_KEY` on Vercel (every visitor would use the Anam plan's minutes;
   free plan = 3-minute sessions, 30 min/month, one session at a time), and test with a real headset in Chrome at
   http://localhost:5178 (Browser pane has no microphone).
