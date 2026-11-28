# Progress

Deadline: **Sunday 29 Nov 2026, 10:00** (Munich). Demo laptop: this Windows 11 machine.

## Status (Sat 28 Nov, early morning)
M1–M5 done, M6 harness running, M7 docs written. See the git log for each milestone.

| Milestone | State |
|---|---|
| M1 engine, text mode | done: gate, disclosure, trust/emotion, patient prompt, ledger, CLI chat, tests |
| M2 web app, text mode | done: picker, student view, live board (SSE), report, history export, replay |
| M3 voice mode | done and tested with typed input over the real Realtime API (WebRTC, recall tool, ~1.1 s median on mini). **Real microphone not tested yet** (see voice checklist) |
| M4 personas + second patient | done: Sabine (worrier), Frank storyteller and worrier swaps; transcripts clearly differ |
| M5 ledger, report, export | done: corrections never reveal locked facts; tests |
| M6 harness + Proof page | done: 5 student styles, deterministic checks + LLM judge, Proof page; tuning prompts on the results |
| M7 demo hardening | docs written (README, demo script, voice checklist, case review); F8/F9 keys; replay |

## Models
Text: `gpt-6-luna` (effort none), about 2 s per text turn, about 1–2 cents per simulated interview.
Voice: `gpt-realtime-2.1` (demo) / `gpt-realtime-2.1-mini` (rehearsal checkbox).

## Needs a human (in this order)
1. **Headset voice test**: run `docs/voice-test-checklist.md` (about 20 min) and paste the results into the chat.
2. **Mentor review** of both cases with `docs/case-review.md`; tell Claude what to change.
3. **Ask Avelios how much the key allows** (the cap), so the final stress run and rehearsals stay inside it.
4. **Rehearse** the 3-minute demo (`docs/demo-script.md`) at least three times, once with a stranger as the judge.
5. **Record the backup video** (Windows: Win+Alt+R with Xbox Game Bar, or OBS) of one good run: student view +
   board side by side, with audio.
6. Before judging: warm-up run, F9, board on the second screen, headset selected.

## Open questions
- Hands-free or push-to-talk at the table? Depends on the room noise test (checklist H).
- Full voice model or mini for the demo? Depends on checklist M.
