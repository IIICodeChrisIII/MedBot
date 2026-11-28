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
deterministic mock patient (text mode only).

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
  `node scripts/vercel-env.mjs` sets the first three from `.env` without printing them.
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
| `cases/frank.json`, `cases/sabine.json` | The patients: facts with depth levels, lay phrasing, unlock rules, trust thresholds |
| `cases/personas.json` | Persona dials (downplayer, worrier, storyteller), voice and style |
| `src/engine/` | Pure TypeScript engine shared by text mode, voice mode and the harness |
| `src/server/` | Express API, ephemeral Realtime keys, live board stream (SSE) |
| `src/web/` | React app: picker, student view, board, report, proof, replay |
| `src/engine/roleplay.ts`, `src/server/rooms.ts` | Peer roleplay: role card, AI monitor, scoring; lobby, matching, rooms |
| `harness/` | Stress test: simulated students, judge, metrics |
| `docs/` | OpenAI notes, demo script, voice test checklist, case review, progress |

## How it works

1. **Case vault + disclosure gate.** Each fact has levels (`says` in lay words). A gate classifies every student
   turn (topics + tags); deterministic rules decide which level unlocks. The patient model only ever sees
   unlocked facts. In voice mode the realtime model must call `recall(topic, specificity)`, and our server
   answers with only what is allowed.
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
Stress test (`--style model,rusher`, `--budget 3`, `--force`, `--mock`, `--concurrency 8`). Results:
`harness/results/` and the **Proof** page.

```powershell
npm test
```
Unit tests (disclosure levels, prerequisites, trust thresholds, repeats, jargon, ledger, history export).

```powershell
npm run validate
```
Checks every case file against the schema.

## Models (see docs/openai-notes.md)
- Text (gate, patient, ledger, harness): `gpt-6-luna`, reasoning effort `none`, picked automatically from
  the models the key allows.
- Voice: `gpt-realtime-2.1` (demo) or `gpt-realtime-2.1-mini` (rehearsal checkbox), WebRTC with ephemeral keys,
  semantic turn detection, `gpt-4o-mini-transcribe` for captions.
