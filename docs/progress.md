# Progress

Deadline: **Sunday 29 Nov 2026, 10:00** (Munich). Demo laptop: this Windows 11 machine.

## Current milestone
M1 done (engine in text mode). Next: M2 web app.

## What works
- Case schema (zod) + Frank's case (`cases/frank.json`, 25 facts / 30 levels, `reviewed: false`).
- Personas: downplayer, worrier, storyteller (`cases/personas.json`).
- Engine: gate (LLM + offline keyword gate), deterministic disclosure and trust/emotion rules, patient prompt,
  ledger (markers + LLM claims), feedback report, structured history export.
- Real provider verified with the team key: `gpt-6-luna` (reasoning effort none), about 2 s per text turn,
  about $0.01 per 19-turn interview (gate + patient + ledger).
- `npm run chat -- --case frank` (add `--mock` for offline, `--persona storyteller` to swap persona).
- 27 unit tests (`npm test`).

## Open questions for the team
- Mentor review of Frank's case (see `docs/case-review.md`, coming in M7).
- API cap: unknown. Please ask Avelios how much the key allows.
