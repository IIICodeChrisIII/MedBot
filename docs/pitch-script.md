# Pitch script — MedBot (Troy, Helmut, Christian)

**3:00 total.** Patients: **Daniel** (stoic) and **Lena** (worrier). Same illness: a sudden "thunderclap" headache
after exertion, suspected bleed in the brain (subarachnoid haemorrhage). Cases: `cases/daniel.json`,
`cases/lena.json`; the full six-question version is `docs/demo-thunderclap.md`.

## What the judges want to hear (Avelios brief, `AGENTS.md`)
They judge **how real the conversation feels**. Every part of the pitch shows one of these:

| Criterion | Where we show it |
|---|---|
| Naturalness: fast replies, turn-taking, stays in character | Live demo; Christian's number: about 1.5 s from end of question to first word |
| Medical consistency: facts fixed, nothing invented | Both answer from a fixed case; evidence slide (0 leaks, 48/48 trick questions) |
| **Personality: same disease, two different people** | Same three questions to Daniel and Lena, opposite reactions |
| Selective disclosure in lay language | Follow-up questions bring up deeper levels; the iceberg shows what stayed hidden |
| A demo that works | Live, with text fallback and a backup video |

Say it in their words: "same disease, different person", "only reveals what you ask", "in lay language",
"never invents", "measured, not one lucky run".

## Timing

| Time | Who | Part |
|---|---|---|
| 0:00 – 0:15 | Troy | Intro |
| 0:15 – 0:45 | Troy | Daniel live, 3 questions |
| 0:45 – 1:15 | Helmut | Lena live, the same 3 questions |
| 1:15 – 1:45 | Helmut | The iceberg on Lena's report |
| 1:45 – 2:15 | all | **Buffer**: slow answers, a retry, one-line explanations |
| 2:15 – 2:45 | Christian | 2 slides |
| 2:45 – 3:00 | Helmut | Outro |

## Setup
- Run **locally** (`npm run dev`, http://localhost:5178), Chrome, headset, push-to-talk (hold Space).
- Patient → **Practice** (OSCE adds 60 s of reading). Mode **Video** on stage; **rehearse in Voice only** (Anam
  minutes are kept for the pitch). If the face lags, switch to Voice only.
- Board on the second screen (F8, F11); Christian points at it. One warm-up, then **F9**.
- Clipboard: "Subarachnoid haemorrhage" for the diagnosis step.
- Tabs: technical deck (https://claude.ai/artifact/D1Tb5uX6yQsKRYL8LGbJAG), Proof page, backup video.

## The script

### 0:00 – 0:15 · Troy · Intro (about 35 words)
> "Medical students learn to take a history on paid actors: a few slots a term, someone always watching.
> MedBot is a patient you can interview by voice, any time, as often as you need. This is Daniel."

### 0:15 – 0:45 · Troy · Daniel (stoic: calm, precise; the danger hides behind the calm)
Daniel speaks first: *"I have a headache that won't go away. My husband insisted we come in."*

| Troy says | Daniel should answer (case wording) | Board |
|---|---|---|
| "Hi Daniel, I'm Troy. What were you doing when the headache started?" | "I was at the gym, lifting weights. Deadlifts. I had just put the bar down." | Red flag: started on exertion |
| "How quickly did it reach full strength: seconds or minutes?" | "All at once. From nothing to full strength in a few seconds. As if someone had hit me on the back of the head." | Red flag: sudden onset, both levels |
| "Is this the worst headache you've ever had?" | "Nine out of ten, right now. When it started it was a ten. It is the worst headache I have ever had." | Red flag: worst ever |

Christian, one line while pointing (from the buffer): *"Three red flags, said in a completely even voice."*

### 0:45 – 1:15 · Helmut · Lena (worrier: frightened, full of questions)
> "Same illness. Same three questions. A different person."

Lena speaks first: *"Sorry, my head is splitting and I'm really scared. Is it something bad?"*

| Helmut says | Lena should answer | Contrast |
|---|---|---|
| "Hi Lena, I'm Helmut. What were you doing when the headache started?" | "We're moving flat today. I was carrying a heavy box of books up to the fourth floor." She may add, unasked: "Is it a stroke? I looked it up in the car." | She volunteers her fear; Daniel volunteered nothing |
| "How quickly did it reach full strength: seconds or minutes?" | "All at once. Out of nowhere. In seconds… like a bang inside my head." | Same fact, her own words |
| "That sounds really frightening. Is this the worst headache you've ever had?" | "Ten out of ten. Honestly, ten. It's the worst headache of my life." | Daniel: "nine, right now"; Lena: "ten, honestly" |

If an answer comes out short: "Seconds, or longer?" / "And at the start, the worst ever?" (about 5 s each).

### 1:15 – 1:45 · Helmut · The iceberg (about 65 words)
**End interview** → paste "Subarachnoid haemorrhage" → continue to the report.
> "Every patient is an iceberg. Above the water, what they say on their own. Below, what you only get with the
> right question, a follow-up, or their trust. Now the water drains. Teal is what I found. This red flag I
> missed: I never asked about a stiff neck. And her father died of a brain bleed: she only tells you once she
> trusts you."

What the report shows: diagnosis graded, 3 of 4 red flags (neck stiffness missed, on purpose), the father's brain
bleed still hidden (needs a family question, a follow-up and trust 75).

### 1:45 – 2:15 · Buffer
Use it for slow answers. If still free at 1:45, add **one** (about 15 s):
- Helmut: "The clinical note is written only from what I asked, and exports as FHIR for a hospital system."
- Helmut asks Lena: "Any stiffness in your neck?" before ending, and the fourth red flag surfaces live (then
  drop "I missed the neck" from the iceberg lines).

### 2:15 – 2:45 · Christian · How it works (2 slides, about 70 words)
Slide 1, one answer:
> "While you speak, we transcribe live and our rules decide which facts you have earned, before the patient
> answers. The voice model only ever sees those. Then a ledger checks every answer against the case."

Slide 2, evidence:
> "Simulated students, jailbreakers included: zero leaks in a hundred interviews, 48 of 48 trick questions, and
> about one and a half seconds from your last word to his first."

Backup slides at the end of the deck (for questions): the iceberg in data, and the personality dials.

### 2:45 – 3:00 · Helmut · Outro (about 35 words)
> "A patient who stays in character, never invents, and only tells you what you earn. Next: mentor-reviewed
> cases, breaking bad news, and FHIR into hospital systems. MedBot: a patient at eleven at night. Thank you."

## If something goes wrong
- Voice does not connect: switch to **Text only** and type the same questions; the board works the same.
- Room too loud: push-to-talk is the default; speak close to the headset mic.
- Everything fails: **Past sessions → Replay** the rehearsal on the board, or play the backup video.

## Likely judge questions (one-line answers)
- *How do you stop it inventing?* Our gate decides the facts before the answer; the voice model only gets those.
  A ledger checks every answer and corrects slips next turn, never by revealing a locked fact.
- *Is it medically right?* Structured case files with lay wording and red flags; mentor review still pending
  (`docs/case-review.md`): all cases are marked unreviewed.
- *Latency?* Voice bench, prompts v12: first audio median 0.91 s after the answer is requested, about 1.5 s
  from the end of the question (p90 about 1.8 s). The face adds about 1.0–1.6 s.
- *Why OpenAI and not Gemini Live?* We measured Gemini 3.8 Live: slightly faster (0.79 s vs 0.91 s), but it
  added medical disclaimers, which break the character.
- *Two patients, really different?* A blind judge, reading only the patient's lines, named the personality in
  17 of 18 interviews.
- *Does it read the student's emotions?* No: behaviour only (pace, pauses). Inferring emotions is prohibited in
  education under the EU AI Act, Art. 5(1)(f).
- *Teachers?* The case creator turns a two-line brief into a full case, validated and stress-tested.

## To rehearse
- Three full runs with a stopwatch, once with someone outside the team as the judge.
- The tables show the case wording; the live model paraphrases. Note what it actually says in rehearsal.
- `npm test` includes `tests/demo-script.test.ts`, which checks these questions still unlock the red flags offline.
- Record the backup video from one clean rehearsal.
