# MedBot, the virtual interview patient

HackaTUM 2026 · Avelios challenge "VIP – Virtual Interview Patient".

Medical students interview a virtual patient by voice to practise history-taking. The main case is Frank, a
baker with chest pain. **Every patient is an iceberg**: Frank
says almost nothing on his own; good questions bring facts to the surface, follow-ups go deeper, and his real
fear only comes up when he trusts you. At the end the water drains away and the student sees what they found,
what stayed hidden, and coaching notes.

## Run it (Windows 11, PowerShell)

Needs Node 22 or newer.

```powershell
npm install
```

```powershell
Copy-Item .env.example .env
```

Put the team's OpenAI key into `.env` (`OPENAI_API_KEY=...`). Without a key everything still runs offline on a
deterministic mock patient (text mode only). With an Anam key as well (`ANAM_API_KEY=...`), the patient in voice
mode has a live, lip-synced face.

```powershell
npm run dev
```

Open http://localhost:5178. Press **F8** for the live board window, **F9** to reset, **F10** to switch light/dark.

## Hosted version (Vercel)

Live at https://frank-virtual-patient.vercel.app (project `wuerth-platform/frank-virtual-patient`).
Colleagues enter the team access code once per browser; the code is in `.access-code` (not in git).

- The API runs as one Vercel function (`api/index.js`, bundled from `src/server/vercel-entry.ts`), the frontend
  as static files from `dist/`. Sessions and teacher-made cases live in Upstash Redis (`KV_*` variables).
- Environment variables on Vercel: `OPENAI_API_KEY`, `APP_ACCESS_CODE`, `OPENAI_TEXT_MODEL`, plus the Redis ones.
  `node scripts/vercel-env.mjs` sets the first three from `.env` without printing them, plus `ANAM_API_KEY` (the
  patient's face; set on production since Sat 28 Nov, so every visitor's voice interview uses the Anam plan's minutes).
- Code lives at https://github.com/IIICodeChrisIII/MedBot (private); team rules for agents are in `AGENTS.md`.
- Deploys are automatic: on this laptop, git hooks deploy `main` whenever it reaches GitHub (a push from here, or
  a pull of colleagues' commits). They check types and run the tests first; the log is `.git/vercel-deploy.log`.
  Enable them once per clone with `npm run hooks`. To deploy by hand (PowerShell blocks npm's .ps1 launchers
  here, so call the CLI through node):

```powershell
node .\node_modules\vercel\dist\vc.js deploy --prod
```

- To change the access code: edit `.access-code`, run `node scripts/vercel-env.mjs`, then redeploy.

## What is where

| Path | What |
|---|---|
| `cases/frank.json`, `cases/sabine.json`, `cases/daniel.json` | The patients: facts with depth levels, lay phrasing, unlock rules, trust thresholds, examination findings, trick-question probes |
| `cases/personas.json` | Persona dials (downplayer, worrier, storyteller, stoic), voice and style |
| `src/engine/` | Pure TypeScript engine shared by text mode, voice mode and the harness |
| `src/server/` | Express API, ephemeral Realtime keys, live board stream (SSE) |
| `src/web/` | React app: picker, student view, board, report, proof, replay |
| `src/engine/roleplay.ts`, `src/server/rooms.ts` | Peer roleplay: role card, AI monitor, scoring; lobby, matching, rooms |
| `harness/` | Stress test: simulated students, judge, metrics |
| `docs/` | OpenAI notes, demo script, voice test checklist, case review, progress |

## How it works

1. **Case vault + disclosure gate.** Each fact has levels (`says` in lay words). A gate classifies every student
   turn (topics + tags); deterministic rules decide which level unlocks. The patient model only ever sees
   unlocked facts. In voice mode the default is **fast answers (pre-recall)**: a live transcript (Deepgram) lets the
   server run the same gate while the student is still talking, and the answer gets a "note for this turn" with only
   what is allowed, so it needs no extra model pass. Without the live transcript the realtime model calls
   `recall(topic, specificity)` and our server answers with only what is allowed.
2. **Persona dials.** Anxiety, talkativeness, downplaying, health literacy, starting trust and humour compile
   into answer length, tone, jargon the patient does not understand, disclosure speed and a voice.
3. **Trust and emotion.** Open question +6, closed +2, empathy +15, explaining why +8, ICE question +6,
   jargon −12, interruption −8, three closed questions in a row −4, repeated questions 0. Moods: guarded,
   neutral, relaxed, anxious, reassured, irritated, frightened. Every change is logged with a reason.
4. **Fact ledger.** After every patient turn: deterministic leak markers, jargon and character-break checks,
   plus an LLM claim check. Improvised harmless details are kept consistent; contradictions get a correction
   note on the next turn (never one that reveals a locked fact).
5. **Board + report.** Live iceberg, trust meter, mood, ledger flags; report with drain animation, red flags,
   coaching notes, counts, and a structured history export (JSON).
6. **Stress-test harness.** Five simulated student styles run full interviews in text mode; a judge counts
   leaks, lockouts, contradictions, invented facts, character breaks and patient jargon.
7. **Case creator for teachers** (`#/create`, "New patient" on the picker). A two-line brief becomes a drafted
   case file, which the teacher can edit in a form. A validator checks it, saving writes `cases/<id>.json`
   (`reviewed: false`), and a quick stress test with three simulated students shows leaks and gaps before
   anyone interviews the new patient. About 40 s and under a cent per draft.
8. **Diagnosis and feedback.** After "End interview" the student gives a diagnosis (and, optionally, what points to
   it). It is graded against the hidden diagnosis (correct, partly right, not the diagnosis; evidence only from what
   the student elicited) and counts towards the XP. The report leads with four tiles (diagnosis, red flags found,
   facts found, empathy), scores the six Calgary-Cambridge communication skills with the student's own words as
   evidence, lists missed moments, and writes the clinical note (plus a FHIR-shaped Composition download). On the
   iceberg, red flags (red triangle, sonar ping, hazard stripes when missed) and key teaching facts (star, ring,
   glint) stand out, and routine facts step back.
9. **Formats.** Practice (Socratic hints that never see the case), OSCE station (60 s door note, 8 minutes) and a
   3-minute red-flag sprint.
10. **Learning loop** (`#/learn`, in the browser only): XP and levels, a day streak with a weekly freeze, a daily goal,
    spaced review cards for missed red flags, mastery per area, badges, an opt-in weekly leaderboard (nickname only)
    and **"Practise my weak spots"**: the case creator writes a new patient for the three weakest areas.
11. **Installable app.** Manifest, icons and a shell-only service worker: "Add to Home Screen" on a phone gives an
    app with a bottom bar; review cards work offline.
12. **Shared-key safety.** Estimated spend per day with a daily cap (`DAILY_SPEND_CAP_USD`, default $15 when hosted)
    and rate limits per address. Offline mode keeps working when the cap is reached.
13. **The patient's face** (voice mode, needs `ANAM_API_KEY`). An Anam real-time avatar in audio passthrough mode:
    the voice stays gpt-realtime's, the browser streams that audio to Anam (24 kHz PCM), and Anam sends back a
    lip-synced face with the voice in the same stream. Anam never hears the student or decides what is said. The
    face's expression follows the patient's mood (Director Notes cues: concerned, distressed, angry, warm), and its
    style comes from the persona dials. It adds about 1 to 1.5 s before each answer; latency, captions and barge-in
    use the moment the student actually hears the face. If the face fails or drops, the voice carries on alone.
    The "face" box in the voice options switches it off. Faces per patient are in `src/server/avatar.ts`;
    `node scripts/anam-avatars.mjs list` shows the stock faces, `create <name> <photo>` makes one from a portrait.

8. **Practice with a person** (`#/together`). Two students who are online at the same time are paired; one plays
   the patient from a role card, the other takes the history (text or voice). The AI listens: it tells the patient
   what the doctor has earned and how they feel, checks what the patient reveals, and scores both at the end
   (points, acting score, badges, feedback). Then they switch roles with a new patient.

## Commands

```powershell
npm run chat -- --case frank
```
Text chat in the terminal (`--persona storyteller`, `--mock`, `--debug`; `/board`, `/end`, `/interrupt <text>`).

```powershell
npm run stress -- --case all --runs 40 --turns 22
```
Stress test (`--style model,rusher`, `--persona all`, `--budget 3`, `--force`, `--mock`, `--concurrency 8`). A blind
judge also guesses each patient's personality from their lines. Results: `harness/results/` and the **Proof** page.

```powershell
npm run probes -- --case all --repeats 2
```
Trick questions in fresh interviews: false premise, narrow question, a test result that does not exist, diagnosis
bait, jailbreak, the same question twice (plus each case's own `probes`).

```powershell
npm run voice-bench -- --case all --model gpt-realtime-2.1
```
Voice stress test without a browser: typed questions, spoken answers over the realtime model, first-audio latency
and the ledger's checks on the transcripts (about $0.04 per patient on the mini model).

Fast answers: `--flow prerecall` (add `--speak` to act like a student who is still talking). Gemini Live comparison
(needs `GEMINI_API_KEY`): `npm run voice-bench-gemini -- --flow prerecall`.

```powershell
node scripts/make-icons.mjs
```
Redraws the app icons in `src/web/public/icons/`.

```powershell
npm test
```
Unit tests (disclosure levels, prerequisites, trust thresholds, repeats, jargon, ledger, history export, coach,
note, viva, stations, hints, learner profile, streak, review cards).

```powershell
npm run validate
```
Checks every case file against the schema.

## Responsible use (EU AI Act)

- **Behaviour only, never feelings.** Voice mode measures how the student speaks: pace (syllables a second, shown as
  words a minute), filler words and pauses (`src/engine/delivery.ts`). It never infers how the student feels.
  Inferring a person's emotions in an education setting is prohibited by the EU AI Act (Art. 5(1)(f), applies since
  2 Feb 2025), so the report says "you spoke at 290 words a minute", never "you were nervous".
- The **patient's** mood (guarded, anxious, relaxed...) is a simulated state that follows deterministic trust rules
  from what the student said; it is not a judgement about the student. In peer roleplay the same applies to the
  role card's mood cues.
- Known limit: the transcriber (`gpt-transcribe`) drops most "um" and "uh", so filler counts run low. Pace and
  pauses come from the browser's own microphone timing and are not affected.
- This is our reading, not legal advice: to be checked with the Avelios mentors.

## Models (see docs/openai-notes.md)
- Text (gate, patient, ledger, harness): `gpt-6-luna`, reasoning effort `none`, picked automatically from
  the models the key allows.
- Voice: `gpt-realtime-2.1` (demo) or `gpt-realtime-2.1-mini` (rehearsal checkbox), WebRTC with ephemeral keys,
  push-to-talk by default (optional hands-free semantic turn detection), `gpt-transcribe` for captions. With "fast face"
  the voice comes over a WebSocket and goes straight into the face.
- Live transcript for fast answers: Deepgram `nova-3` streaming (`DEEPGRAM_API_KEY`, role Member). The gate runs with
  OpenAI priority processing (`OPENAI_GATE_PRIORITY`, on by default).
