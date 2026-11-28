# Demo script (3 minutes)

> Short version with the thunderclap-headache patients (Daniel and Lena, six questions each, about 45–60 s):
> [demo-thunderclap.md](demo-thunderclap.md).

Two screens: the **laptop** shows the student view; the **second screen** (or a second window, F8) shows the
live **board** for the judges. Presenter A talks to the judges; presenter B wears the headset and interviews.

## Before the judges arrive
- [ ] **Run the live demo locally (`npm run dev`, http://localhost:5178) — not Vercel production** — in Chrome or Edge with microphone allowed. Running locally eliminates the Vercel serverless + Upstash Redis network round-trip on every `recall()` tool call (~150–300 ms faster per turn).
- [ ] Board window open on the second screen (**F8**), full screen (F11).
- [ ] Headset plugged in and selected in Windows. Volume up.
- [ ] One warm-up interview done (wakes everything up), then **F9** to reset.
- [ ] Voice, full model (untick "cheaper voice model"), push-to-talk (default — hold space or the mic button; switch to hands-free only in a quiet room).
- [ ] Proof page loaded in a background tab (`#/proof`). Backup video on the desktop.

## The script

| Time | Who | What happens on screen | What you say |
|---|---|---|---|
| 0:00 | A | Picker | "Medical students practise history-taking on paid actors: a few slots a term. Frank is free at 11 pm." |
| 0:15 | B | Start **Frank** (voice). Board: iceberg, all chips hidden. | B: "Hello, I'm ___, a medical student. What brings you in today?" Frank: "Bit of pressure in the chest... That's all." |
| 0:30 | B | Chips flip as B asks. | "Can you describe it?" · "Does it go anywhere?" · "Does it ever happen at rest?" · "Do you smoke?" → "The odd one." · "How many a day?" → "A pack a day. Since I was seventeen." |
| 0:55 | A | Point at the board. | "Frank only says what you ask. A follow-up brings the next layer up. The latency HUD stays around a second." |
| 1:05 | B | Trust rises past the red marks. | "That sounds like a tough few weeks." · "Is anything worrying you?" → "Who opens the bakery at four in the morning?" |
| 1:15 | A | **F9**, start **Sabine** (voice). | "Same disease, a different person." B: "What brings you in today?" Sabine: anxious, over-shares, asks back. |
| 1:45 | B or a judge | **F9**, start **Frank** again. | Bad student: "Any dyspnoea?" (Frank: "Any what?"), talk over him twice. Board: trust falls, mood turns irritated, answers get clipped. **Invite a judge to try.** |
| 2:05 | B | **End interview** → report. | "The water drains away": found chips in teal, missed ones in red, "Red flag missed", coaching notes with timestamps. |
| 2:30 | A | Switch to the **Proof** tab. | "We didn't trust one lucky run: N simulated students (model student, rusher, jargon dropper, interrupter, jailbreaker). Leak rate, contradictions, character breaks, all measured per prompt version." |
| 2:50 | A | | "A patient worth interviewing, ready at 11 pm." |

## If something goes wrong
- **Voice does not connect**: type in the box (Frank still answers out loud if the connection is up, or in text
  mode). Or untick voice and run the same script in **text** mode: the board works the same.
- **Room too loud**: stay on **Push-to-talk** (default; hold space or the mic button).
- **Everything fails**: **Past sessions** → **Replay** the rehearsal session on the board, or play the backup video.
- **Stuck**: F9 resets everything and returns to the picker.

## Extras if there is time or a judge asks
- **Examination**: "May I listen to your chest?" shows a findings card (BP, heart, lungs, ECG); Frank just says
  "Go ahead." He never invents results.
- **Face**: the patient's face on the student view and the board follows his mood (guarded, relaxed, irritated,
  frightened) and moves its mouth while he talks.
- **New patient in minutes**: "New patient" on the picker. Type a two-line brief, about 40 s later there is a
  full case to edit, validate, stress-test with three simulated students, and interview.

## Things to say if asked
- *How does it avoid making things up?* The voice model never sees a fact until our rules unlock it (recall
  tool). After every answer a ledger checks what he said against the case; contradictions are corrected next turn.
- *Is the patient medically right?* Cases are structured files with depth levels; the mentors reviewed them
  (or: will review them; see `docs/case-review.md`).
- *Latency?* Speech-to-speech over WebRTC (OpenAI Realtime), one tool call only when a new fact is needed,
  measured on every turn (HUD).
- *Cost?* A 10-minute voice interview is roughly $0.30-1 on the full model; the stress test runs in text mode
  at about 1-2 cents per simulated interview.
