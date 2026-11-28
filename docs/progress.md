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
  laptop" switch sets the noise filter. Push-to-talk keeps the mic open 250 ms after release.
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

### Sat 28 Nov evening: peer roleplay (branch `feature/peer-roleplay`, not on main yet)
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
- Voice: `gpt-realtime-2.1` (demo) or `gpt-realtime-2.1-mini` (tick "cheaper voice model" for rehearsals).
- Spent so far on the team key (estimate): about $3.50 (harness about $3.25, the rest text, voice and case-creator tests). The cap is unknown.

## Needs a human (in this order)
1. **Headset voice test**: run `docs/voice-test-checklist.md` (about 20 min) and paste the results into the chat.
2. **Mentor review** of both cases and the exam findings with `docs/case-review.md`; tell Claude what to change.
3. **Ask Avelios what the key's cap is**, so rehearsals stay inside it.
4. **Rehearse** the 3-minute demo (`docs/demo-script.md`) at least three times, once with a stranger as the judge.
5. **Record the backup video** of one good run (student view and board side by side, with audio).
   Windows: Win+Alt+R (Xbox Game Bar) or OBS.
6. Before judging: warm-up run, F9, board on the second screen, headset selected, voice model chosen.

## Open questions
- Hands-free or push-to-talk at the table? Depends on the room noise test (checklist H).
- Full voice model or mini for the demo? Depends on checklist M.
- Turn-detection setting ("waits": long / medium / short)? Depends on checklist F.
