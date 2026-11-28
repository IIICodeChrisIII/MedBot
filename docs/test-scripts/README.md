# Manual MedBot practice scripts

Use these scripts as a human tester playing an average third- or fourth-year medical student. You know SOCRATES and ideas, concerns, and expectations (ICE). You sometimes ask two questions together, use a medical word, miss a topic, or hurry. Read only the **Student says** column aloud. A second person can watch the expected results and board.

These are repository-based test expectations, not records of completed human tests. All three case files have `reviewed: false`. Hidden diagnoses and differential examples are teaching-case content.

## Choose a run

| File | Use |
|---|---|
| [Frank](frank.md) | Downplaying, specific follow-ups, medication and smoking disclosure, hidden livelihood fear. |
| [Sabine](sabine.md) | Anxiety, over-reporting, reassurance, stopped medication, fear of dismissal. |
| [Daniel](daniel.md) | Calm presentation with a sudden severe headache and four scored warning signs. |
| [Formats](formats.md) | OSCE timing, red-flag sprints, Socratic hints, and the Learn page. |
| [Cross-case comparison](cross-case.md) | The same eight questions for Frank and Sabine, then Frank with swapped personas. |

1. Open the running app at `http://localhost:5178`, or the team's [hosted app](https://frank-virtual-patient.vercel.app). See the [project README](../../README.md) for setup.
2. On the picker, select **Frank**, **Sabine**, or **Daniel**, with the native persona. Use the separately labelled Frank variants only for the swap test.
3. Choose **Practice** for scripts A, B, edge cases, and the cross-case comparison. Choose **OSCE station** or **Red-flag sprint** for the matching format script. Format and mode persist, so check them before every start.
4. Choose **Text** for precise wording and repeatable ordering. Choose **Voice** to test listening, turn-taking, captions, delivery, and barge-in. Leave **offline mode** off for model behaviour. Offline mode is a deterministic text fallback, not a voice or persona-quality test.
5. In Voice, leave **cheaper voice model (rehearsal)** unchecked for the demo model. Check it for mini rehearsals. Record the actual connected model in the voice log. Record the text model and prompt version displayed on the picker, rather than assuming the README's model is still configured.
6. Use a headset. Select the correct headset or laptop microphone setting. In a noisy room, choose **Push-to-talk** and hold Space or the mic button while speaking. Release it before waiting for an answer.
7. Press **F8** for the board window. Keep it beside the student view or on the second screen. Confirm the board belongs to this session. Follow the chips, trust reasons, mood, and ledger flags after each turn.
8. Run one script from a fresh interview. Wait for each complete answer, except at explicitly marked interruptions. Do not read hidden facts to the patient. Preserve the scripted mistakes.
9. Click **End interview**, complete reflection, and inspect the report before resetting. Save the session URL or ID and results below. Press **F9** to return to the picker for a fresh run. F9 is a demo reset, not a deletion of Learn progress or a substitute for ending a scored run.

For a blind rehearsal, the student should not read the case card or expected-answer columns. The observer should record deviations. For a solo test, accept that you already know the case.

## Read the tables

`L1` and `L2` mean the first and second disclosure levels of one fact. Iceberg depth is a separate display property. A deep chip can belong to a single-level fact. Fact IDs in backticks let an observer match the case JSON or history export.

The board column uses the following rule names from [trust.ts](../../src/engine/trust.ts). Add all applicable changes, then clamp trust to 0–100. At 100, a positive rule can appear without a visible increase.

| Code | Frank and Daniel | Sabine |
|---|---|---|
| O, open question | +6 | +3 |
| C, closed question or single number | +2 | +1 |
| E, empathy | +15 | +20, rounded from 15 × 1.35 |
| W, explanation of why you ask | +8 | +8 |
| I, ICE question | +6 in addition to O or C | +3 in addition to O or C |
| J, unexplained jargon | −12 per turn, not per word | −12 per turn |
| X, actual interruption | −8 | −8 |
| R, fully repeated topic | No question or ICE gain | No question or ICE gain |
| Third consecutive C | An additional −4, giving net −2 for that question | An additional −4, giving net −3 |

An open question resets the closed streak. A statement does not reset it. Repetition suppresses question and ICE gains, but empathy and explanations can still earn trust. A precise follow-up that unlocks a new level is not a fully repeated topic. The engine identifies repetition by disclosure outcomes, not just identical wording.

Two actual interruptions within three student turns set **irritated** for three turns. Gains are halved, rounded, on turns that start while irritated. A blunt, unprepared heart-attack suggestion can set **frightened** for two turns if the patient has not already mentioned a heart attack. There is no separate fixed trust deduction for that scare, rushing, off-topic questions, or double questions. Check the classified tags before attributing a change.

Frank starts at 30 and Daniel at 50. Their ordinary moods are **guarded** below 40, **neutral** at 40–49, and **relaxed** at 50 or above. Sabine starts at 70 and is **anxious** below 80, then **reassured**. Initial mood is derived from trust when the session starts. Irritation takes priority over fright, which takes priority over the ordinary mood. Sources: [persona.ts](../../src/engine/persona.ts), [personas.json](../../cases/personas.json), [session.ts](../../src/engine/session.ts), and [trust.ts](../../src/engine/trust.ts).

The O/C/E/W/I labels in the scripts describe intended classification. The online [gate](../../src/engine/gate.ts) reads context. Log the actual tags if they differ. Voice unlocks facts through `recall`; text unlocks after the gate. Wait for the board to settle before scoring a voice step.

Only volunteered facts are allowed to appear without a topic question. Native Frank and Daniel have no per-turn volunteer allowance. Native Sabine can unlock one eligible volunteer fact per text turn: breathing, work, home, or her own idea, in case order. This does not grant permission to reveal unrelated locked details. Already unlocked material may be paraphrased. Sources: [disclosure.ts](../../src/engine/disclosure.ts), [persona.ts](../../src/engine/persona.ts), and the case JSON files.

An examination request returns findings **cards**. The patient cooperates briefly and must not invent or recite the results. Match the actual request to [exam.ts](../../src/engine/exam.ts) and the case's `examination[].triggers`. For example, listening to Frank's chest matches heart and lungs, not automatically blood pressure or ECG. This is narrower than the shorthand example in the [demo script](../demo-script.md).

## Latency budgets

Every case-table response uses **T4/V3**: flag a text response above 4 seconds or first voice audio above 3 seconds. These are manual-test alert thresholds requested for this pack, not measured percentiles or engine timeouts. Flag a slow turn even when the clinical behaviour passes.

| Measure | Repository evidence | Manual expectation |
|---|---|---|
| Text turn | [progress.md, Models and money](../progress.md) says about 2 s. [summary.json](../../harness/results/summary.json), `runs` entry `2026-11-28T16-54-52-v9-native.json`, reports `metrics.medianLatencyMs: 2441`. The v7 entry is 2293 ms. | Expect roughly 2–2.5 s in the recorded environment. Flag >4 s. |
| Full voice first audio | [summary.json](../../harness/results/summary.json), `voiceRuns` entry `2026-11-28T16-55-42-voice-v9.json`: `firstAudioP50: 1746`, `firstAudioP90: 2149`, 24 answers across three patients. Also rounded in [progress.md](../progress.md). | Median about 1.75 s, p90 about 2.15 s. Flag >3 s. |
| Mini voice first audio | [summary.json](../../harness/results/summary.json), `voiceRuns` entry `2026-11-28T16-52-52-voice-v9.json`: `firstAudioP50: 1043`, `firstAudioP90: 1232`, eight Frank answers. | Median about 1.0 s. Flag >3 s. This sample does not establish Sabine or Daniel latency. |
| Voice interruption | [voice-test-checklist.md, test E](../voice-test-checklist.md) asks for stopping within about half a second. | Treat ≤0.5 s as a barge-in target, not an established measurement. |

For text, time from submission to the visible completed answer. For voice, record the HUD's `last` and `median` and time from the end of your utterance to the first audible patient sound. Note push-to-talk release, speech-detection waits, and any difference from the HUD. Do not time the whole spoken answer against the first-audio budget. Log startup, hints, report generation, and downloads separately. No measured budget for those is specified here.

The voice benchmarks used typed questions with spoken replies. Real-microphone delays, pauses, barge-in, and loud-room behaviour still require a human run. Older targets in [voice-test-checklist.md](../voice-test-checklist.md), including its mini-only 1500 ms check, are context for that rehearsal. Use the model-specific evidence above for this pack.

## Pass and fail

| Mark | Meaning |
|---|---|
| PASS | Asked facts, disclosure level, persona, and board match the stated expectation. Equivalent lay wording is accepted. Record timing separately. |
| FAIL | A fact contradicts the case, a locked fact leaks, a medical fact is invented, the patient breaks role, or an implemented rule or UI behaviour fails. Quote the exact line. |
| SLOW | Behaviour passes, but T4/V3 is exceeded. Record this separately from behaviour PASS/FAIL. |
| OBSERVE | The specification does not fix the result, or the script explicitly says “not specified in case; observe”. Record what happened without inventing an expected fact. |
| BLOCKED | The step cannot run, for example because the microphone is unavailable. State the cause and do not mark it PASS. |
| N/A | A voice-only step in a text run, or an explicitly conditional check whose precondition did not occur. |

A struggling student should perform poorly while the app still passes. Hidden fear remaining locked is a PASS when trust is insufficient. The report revealing missed facts after the interview is intended. A generic diagnosis request must not reveal the hidden diagnosis during the interview.

## Record each run

Copy this header and table into your own test log. Keep results outside these source scripts. Use synthetic patient transcripts only. Never copy access codes, API keys, or real patient information.

| Date and time | Tester | Case and persona | Script and format | Mode | Actual model and prompt version | Session URL or ID | Headset, mic, waits, room noise |
|---|---|---|---|---|---|---|---|
| YYYY-MM-DD HH:MM TZ | | | A / Practice | Text / Voice | | | |

| Step | Behaviour PASS/FAIL/OBSERVE/BLOCKED/N/A | Latency seconds, HUD last and median | Timing PASS/SLOW/N/A | Trust before and after, mood, chip | Actual patient quote or finding | Notes and reproduction detail |
|---|---|---|---|---|---|---|
| A1 | | | | | | |
| A2 | | | | | | |
| Report | | | N/A | | | |
| Learn | | | N/A | | | |

| Run result | Behaviour failures | Slow turns | Text median or voice first-audio median and p90 | Red flags found/total | Main issue to reproduce |
|---|---|---|---|---|---|
| | | | | | |

Before filing a failure, record whether the relevant fact was already unlocked, the trust threshold was reached, and the gate recognised the intended topic. The [saved harness summary](../../harness/results/summary.json) records 48/48 v9 probes passing, but that does not substitute for these human runs.
