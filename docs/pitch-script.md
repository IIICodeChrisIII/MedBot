# Pitch script — MedBot (Troy, Helmut, Christian)

**Troy says everything up to the report; Christian does only the technical part at the end (Proof page and technical buffer lines).**

**3:00 total.** Patients: **Daniel** (stoic) and **Lena** (worrier). Same illness: a sudden "thunderclap" headache
after exertion, suspected bleed in the brain (subarachnoid haemorrhage). Cases: `cases/daniel.json`,
`cases/lena.json`; the full six-question version is `docs/demo-thunderclap.md`.

## What the judges want to hear (Avelios brief, `AGENTS.md`)
They judge **how real the conversation feels**. Every part of the pitch shows one of these:

| Criterion | Where we show it |
|---|---|
| Naturalness: fast replies, turn-taking, stays in character | Live demo; Christian's number: about 1.5 s from end of question to first word |
| Medical consistency: facts fixed, nothing invented | Both answer from a fixed case; Proof page (367 simulated interviews, 0 invented facts) |
| **Personality: same disease, two different people** | Same questions to Daniel (2) and Lena (3), opposite reactions |
| Selective disclosure in lay language | Follow-up questions bring up deeper levels; the iceberg shows what stayed hidden |
| A demo that works | Live, with text fallback and a backup video |

Say it in their words: "same disease, different person", "only reveals what you ask", "in lay language",
"never invents", "measured, not one lucky run".

## Timing

| Time | Who | Part | Screen |
|---|---|---|---|
| 0:00 – 0:10 | Troy | Intro | Patient picker |
| 0:10 – 0:35 | Troy | Daniel live, 2 questions | Interview |
| 0:35 – 1:10 | Troy | Lena live, 3 questions | Interview |
| 1:10 – 1:20 | Troy | Diagnosis | Interview → end |
| 1:20 – 1:50 | Troy | The iceberg on Lena's report | Report, step 1 |
| 1:50 – 2:05 | Christian | Proof | Proof page |
| 2:05 – 3:00 | all | **Buffer**: slow answers, a retry, one-line explanations | |

## Setup
- Run **locally** (`npm run dev`, http://localhost:5178), Chrome, headset, push-to-talk (hold Space).
- Patient → **Practice** (OSCE adds 60 s of reading). Mode **Video** on stage; **rehearse in Voice only** (Anam
  minutes are kept for the pitch). If the face lags, switch to Voice only.
- Board on the second screen (F8, F11); Christian points at it. One warm-up, then **F9**.
- Clipboard: "brain bleeding" for the diagnosis step (the report grades it as correct, 65/100, and names the case
  diagnosis, suspected subarachnoid haemorrhage).
- Tabs: Proof page, technical deck (https://claude.ai/artifact/D1Tb5uX6yQsKRYL8LGbJAG, for questions), backup video.

## The script
Short lines on purpose: the patients do most of the talking.

### 0:00 – 0:10 · Troy · Intro (patient picker)
> "As a neuroscience student, I need practice talking to patients. Let's start with Daniel."

### 0:10 – 0:35 · Troy · Daniel (stoic: calm, precise; the danger hides behind the calm)
Daniel speaks first: *"I have a headache that won't go away. My husband insisted we come in."*

| Troy says | Daniel should answer (case wording) | Board |
|---|---|---|
| "Hi Daniel, I'm Troy. What were you doing when the headache started?" | "I was at the gym, lifting weights. Deadlifts. I had just put the bar down." | Red flag: started on exertion |
| "How quickly did it reach full strength: seconds or minutes?" | "All at once. From nothing to full strength in a few seconds. As if someone had hit me on the back of the head." | Red flag: sudden onset, both levels |

### 0:35 – 1:10 · Troy · Lena (worrier: frightened, full of questions)
> "Next up is Lena: same illness, completely different personality."

Lena speaks first: *"Sorry, my head is splitting and I'm really scared. Is it something bad?"*

| Troy says | Lena should answer | Contrast |
|---|---|---|
| "Hi Lena, I'm Troy. What were you doing when the headache started?" | "We're moving flat today. I was carrying a heavy box of books up to the fourth floor." She may add, unasked: "Is it a stroke? I looked it up in the car." | She volunteers her fear; Daniel volunteered nothing |
| "How quickly did it reach full strength: seconds or minutes?" | "All at once. Out of nowhere. In seconds… like a bang inside my head." | Same fact, her own words |
| "That sounds really frightening. Is this the worst headache you've ever had?" | "Ten out of ten. Honestly, ten. It's the worst headache of my life." | The quote the report shows at the top of the iceberg |

If an answer comes out short: "Seconds, or longer?" / "And at the start, the worst ever?" (about 5 s each).

### 1:10 – 1:20 · Troy · Diagnosis
> "Time to guess what she has. My answer: brain bleeding."

**End interview** → paste "brain bleeding" → continue to the report.

### 1:20 – 1:50 · Troy · The iceberg (report, step 1)
> "The review shows every fact I unlocked, layered like an iceberg. The deeper it goes, the more she trusted me.
> And here's my score."

What the report shows: the three layers (If you ask, If you follow up, If she trusts you), diagnosis correct
65/100, 3 of 4 red flags (stiff neck missed, on purpose; the safety checklist explains why it matters), facts 3/27.

### 1:50 – 2:05 · Christian · Proof (Proof page)
> "This isn't one lucky run: 367 simulated interviews, zero invented medical facts."

Point at the five charts: 0 invented facts, 0 contradictions, 0.9 % said more than asked, 0 % jargon,
0 character breaks (latest run: 18 interviews, 215 answers).

### 2:05 – 3:00 · Buffer
Use it for slow answers. If time is left, add **one** (about 15 s each):
- Troy asks Lena: "Any stiffness in your neck?" before ending, and the fourth red flag surfaces live.
- Christian: "The clinical note is written only from what the student asked, and exports as FHIR for a hospital system."
- Christian: "While you speak, our rules decide which facts you have earned, before the patient answers. The voice
  model only ever sees those."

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
- `npm test` includes `tests/demo-script.test.ts`, which checks these questions (Daniel uses the first two) still unlock the red flags offline.
- Record the backup video from one clean rehearsal.
