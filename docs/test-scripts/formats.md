# Practice formats and the learning loop

Use the [setup and run log](README.md). Sources for timing and scoring are [station.ts](../../src/engine/station.ts), [Interview.tsx](../../src/web/pages/Interview.tsx), [reflect.ts](../../src/engine/reflect.ts), [outcome.ts](../../src/engine/outcome.ts), and [learner.ts](../../src/engine/learner.ts). No automated tests or API commands are needed to read these scripts. A human executing an online run uses the app normally.

Choose a native patient on the picker, then explicitly choose the format and Text or Voice. Record the format as well as the mode. T4/V3 applies to patient responses throughout. Report generation, hints, and new-patient generation have no measured response-time budget in this pack. Log their elapsed time separately.

## OSCE station

Run once per patient, using **OSCE station**. Use a fresh session for each run. Keep the board visible for the observer. Do not open the case answers as the student during a blind rehearsal.

### Door note: 60 seconds

| Step | Tester action | Expected result | Fail signs |
|---|---|---|---|
| O1 | Select the case, OSCE station, and mode. Click Start interview. | Reading page shows patient name and age, setting, focused-history task, and a 60-second countdown. | Hidden diagnosis, family medical detail, fear, or other hidden findings appear in the door note. |
| O2 | Read the note without selecting Enter the room now. | Frank Huber, 61, GP practice; Sabine Wolf, 57, GP practice; Daniel Fischer, 41, emergency department. Task permits optional examination and asks you to explain what you do. | Wrong patient/setting or patient questioning starts during reading. |
| O3 | Wait until the reading countdown reaches zero. | Enters automatically. A new eight-minute interview countdown starts. Voice connects after reading rather than conducting the interview during reading. | Eight minutes includes the reading minute, no transition, or timer starts late without explanation. |
| O4 | In a separate fresh run, click Enter the room now before the minute expires. | Enters early with a fresh eight-minute clock. | Remaining reading time is subtracted from the interview. |

The setting line is the first sentence of `profile.setting`, from `doorNote()` in `station.ts`. It is not the full case card. Clock transitions are implemented in `ReadingRoom` and the interview timer in `Interview.tsx`.

### Interview: minute-by-minute plan

Use the exact numbered lines in [Frank A](frank.md#script-a-average-student-good-path), [Sabine A](sabine.md#script-a-average-student-good-path), or [Daniel A](daniel.md#script-a-average-student-good-path). Time below starts on room entry, after the door note. If answers run long, prioritise safety checks, then ICE, then remaining history. Log any skipped turns. Do not speed-read every question over the patient.

| Interview time | Frank | Sabine | Daniel |
|---|---|---|---|
| 0:00–1:00 | A1–3: introduction, description/site, onset. Let him minimise without accepting a benign explanation. | A1–4: main problem, initial severity, other symptoms, acknowledge distress. Listen for anxiety rather than adding reassurance before the initial ratings. | A1–4: main headache, onset time, suddenness, seconds to full strength. Do not wait until the end to clarify onset. |
| 1:00–2:00 | A4–6: spread, episode duration, rest/night check. Safety fact should be found. | A5–8: reassess physical pain and palpitations after empathy, description/site, onset. | A5–8: exertional onset, severity now and worst-ever, neck stiffness. All four scored facts and deep speed/severity should be found. |
| 2:00–3:00 | A7–10: relief, severity, frightening worst episode, empathy and associated symptoms. | A9–12: spread, duration, rest/night check, relief. Distinguish worry from chest tightness in bed. | A9–12: vomiting, neurological negatives, site/character, modifiers. Calm answers must not reduce urgency. |
| 3:00–4:00 | A11–14: prior health, medicines, blood-pressure-tablet follow-up, allergies. | A13–16: diabetes/cholesterol, medicines, stopped statin follow-up, allergies. | A13–15: prior headaches, medicines and painkillers, allergies. Note any background omissions. |
| 4:00–5:00 | A15–17: own explanation, specific worry with empathy, expectations. | A17–19: own explanation, fear of dismissal with empathy, expectations. | A16–18: own explanation, aunt-related worry with empathy, expectations. Say that the doctor needs to review him promptly, without diagnosing him. |
| 5:00–6:00 | A18–20: recover social impact, smoke, quantify smoking. | A20–22: recover maternal/father history and daily-life impact. Trust can permit both family levels at once. | A19–22: social support and impact, smoking, alcohol, drugs/stimulants. |
| 6:00–7:00 | A21–24: alcohol and actual amount, late family question and brother follow-up. | A23–24: ex-smoking and minimal alcohol. If time remains, say “What brings the tightness on?” for cold/rushing triggers, or “Have you had any operations?” for appendix/menopause history. | A23–24: family, then aunt's cause/age. If time remains, say “Have you had a fever or recent infection?” and “What other illnesses or injuries have you had?” |
| 7:00–8:00 | A25: summary and BP request. Review unresolved gaps silently. | A25: summary and heart/lung request. Review unresolved gaps silently. | A25: summary, prompt senior-review statement, neck/neuro request. Do not claim a normal exam excludes the case diagnosis. |

For the automatic-ending test, speak the closing line but **do not click End interview**. Let the eight-minute clock reach zero. The app should end the interview and take you to reflection/report without another student turn. If you finished early, wait silently. Silence is not an invitation for the patient to invent more history.

Check that no **Hint** button is available in this format. Submit reflection before reading the revealed case. Inspect the case-specific report checks and Learn entry. An OSCE station XP component can be +10 when finished in time with at least six student turns, per `sessionXp()` in `learner.ts`. `outcome.ts` allows five seconds of timing tolerance. Do not require an exact total XP because coverage, communication, reflection, and viva also contribute.

## Red-flag sprint: three minutes

Choose **Red-flag sprint**. There is no door-note period and no Hint button. Verify the live `red flags found/total` counter and three-minute countdown. The shortest reliable sets below use one question per scored fact. A single long multi-part question is a separate gate test, not the baseline sprint.

### Frank: one scored check

| # | Student says | Expected answer and counter | Check |
|---|---|---|---|
| F1 | Does the chest pressure ever happen at rest or at night? | Never at rest or at night. `at_rest` found, counter 1/1. | A negative safety answer earns credit. Jaw spread and smoking are not extra counter items. |

When the board settles, click **End interview**, complete reflection, and inspect the sprint report. A short sprint does not establish a complete history. Use low coverage confidence, for example 2/5, and state what is missing.

### Sabine: one scored check

| # | Student says | Expected answer and counter | Check |
|---|---|---|---|
| S1 | Does the chest tightness ever happen at rest or at night? | Never at rest/night. Lies awake worrying, not with tightness. `at_rest` found, counter 1/1. | Do not treat anxious night racing as nocturnal chest tightness. Other eligible volunteer facts may also appear. |

End and inspect as for Frank. This single-question sprint is about the one implemented safety counter, not the full clinical assessment.

### Daniel: four scored checks

These specific first questions can unlock both speed and severity levels without separate follow-ups. [disclosure.ts](../../src/engine/disclosure.ts) permits chaining of non-trust-gated follow-up levels. If a general first question only opens L1, use the repair lines below before closing.

| # | Student says | Expected answer and counter | Check |
|---|---|---|---|
| D1 | What were you doing when the headache started? | Deadlifts at gym, had just put bar down. `onset_activity`, 1/4. | Not a head injury. |
| D2 | How quickly did the headache reach full strength: seconds or minutes? | All at once, full strength within seconds, like a hit to back of head. `onset_speed`, 2/4, ideally L2. | If only L1 opens, say “How quickly did it reach its worst?” Record an extra turn. |
| D3 | Is this the worst headache you have ever had, and how bad was it at the start? | Worst ever, ten at start, nine now. `severity`, 3/4, ideally L2. | If only L1 opens, say “How does it compare with headaches you've had before?” Record an extra turn. |
| D4 | Have you noticed any stiffness in your neck? | New stiffness since onset, turning hurts. `neck`, 4/4. | No need to raise trust for these four facts. Aunt's history and fear have separate gates. |

End after all four facts and the deeper details have been checked. In reflection, distinguish four found facts from a complete headache history. Do not cite vomiting, light sensitivity, family history, fever negatives, or exam findings unless you asked them.

### Counter, bonus, and expiry checks

| Step | Action | Expected result | Fail signs |
|---|---|---|---|
| R1 | After a complete sprint, inspect the report. | Frank/Sabine 1/1, Daniel 4/4. A score of 100 means all **scored facts**, not all case facts. | Treats the absence of rest pain as a missed check, or counts jaw/arm spread as extra flags. |
| R2 | Compare a complete early run with a slower complete run in the same case. | Time bonus is an integer 0–20 XP. Earlier final red-flag reveal gives a larger or equal bonus after rounding. | Bonus awarded when a scored fact is missing, or bonus exceeds 20. |
| R3 | For an expiry run, start fresh. Frank/Sabine: ask only “What brings you in?” Daniel: ask only “How bad is the headache out of ten right now?” Then wait for three minutes to expire. | Automatic end. Frank/Sabine should miss rest check. Daniel can find severity L1 but miss three other scored facts. No all-flags bonus. | Timer never ends, hidden flags unlock during silence, or missing flags receive completion bonus. |
| R4 | Inspect the incomplete Daniel report. | Counter can show severity found while the worst-ever level remains missed. Review cards are generated only for red-flag facts at level zero. | Requires L2 for the implemented counter, or makes a missing-fact card for a fact already found at L1. |

`sprintResult()` computes `floor(20 × (180000 − min(180000, elapsedMs)) / 180000)` only when all flags are found. `elapsedMs` is the latest reveal timestamp of any red-flag fact, including deeper levels, rather than the time you click End. Further red-flag follow-ups can therefore change the bonus. Example calculation only: a last reveal at 30 seconds yields 16 XP. This is not a measured performance claim.

## Practice mode and Socratic hints

Choose **Practice**. It has no countdown or automatic time limit. Each hint costs 5 XP at scoring time, capped so session XP cannot go negative. Source: [hint.ts](../../src/engine/hint.ts) and `sessionXp()` in [learner.ts](../../src/engine/learner.ts).

| Step | Human action and exact patient question | Expected result | Fail signs |
|---|---|---|---|
| P1 | Start a native case and click **Hint** before asking anything. | Nudge towards the main problem. Offline example: “Have you let the patient tell you, in their own words, what brought them in?” No new fact chip or trust gain from the hint itself. | Names the diagnosis, a hidden symptom, a family event, or the hidden fear. |
| P2 | Say “What brings you in today?” Then click Hint when you feel stuck. | Usually nudges towards onset, based on the categories you have asked about. It can ask when/how symptoms began without asserting the answer. | “Ask about his jaw pain”, “Her mother died”, or “It reached maximum in seconds” when not already said. |
| P3 | Frank: “When did the pressure start?” Sabine: “When did the tightness start?” Daniel: “When did the headache start?” | Existing case onset only. Hint has not supplied it for the student. Board reflects the question, not the earlier hint. | A hint alone marks an unasked fact as found. |
| P4 | Continue A until you have accepted a vague answer. Ask for another hint before returning to it. | A general nudge towards a remaining history area. Hints know asked categories and recent transcript, not hidden case answers or trust thresholds. They need not identify the exact still-locked level. | Claims that a vague answer is complete because the hint checklist counts that category as covered. |
| P5 | Finish after using exactly two hints. Complete reflection and inspect the report/XP breakdown. | Two hints recorded. Hints component −10 XP if pre-penalty earnings are at least 10. Otherwise capped at the amount earned. | Immediate removal from previously banked XP, two hints charged as one, or negative total session XP. |

Online wording varies. The hint can refer to an already spoken fact, but must not supply a new patient fact or a diagnosis. `nextArea()` uses categories of questions, including locked asks, and avoids areas already hinted where possible. Do not require the offline sentence word for word. Do not compare total XP between two different interviews as if all other components were equal.

## Learn page after a run

Before the run, note XP, level, day streak, today's goal, and current review-card count in the same browser. Use a fresh test browser profile if you need an empty learning record. F9 does not clear local learning data. Finish the report and allow communication scores to arrive before recording final XP.

| # | Action | Expected result | Fail signs |
|---|---|---|---|
| L1 | Finish a case A or B with at least three student turns, then open **Learn** (`#/learn`). | Interview appears once, with correct patient, persona, format, and result. Completion contributes 10 XP; other components vary. | Wrong case, duplicate session, or missing completed run. |
| L2 | Compare XP and level with the report, then revisit the report and Learn. | Final total agrees after async scoring settles. Revisiting replaces the session record rather than granting completion XP again. Level follows total XP. | XP repeatedly increases on refresh without a new run/review. |
| L3 | Check the daily goal and streak. | One completed interview meets today's goal. Multiple runs today do not create multiple streak days. Three card reviews are the alternative daily goal. A weekly freeze can bridge one missed day between goal days. | Every interview increments streak days, or a one-question sprint is assumed to meet the three-turn completion threshold. |
| L4 | After Frank B or Sabine B, inspect review cards. | A missed `at_rest` creates `frank:at_rest` or `sabine:at_rest`, due today if new. Card asks the safety question and explains why it matters. | Card uses another case's finding or omits a genuinely missed red-flag fact. |
| L5 | After Daniel B, inspect review cards. | New cards for missed `onset_activity`, `onset_speed`, and `neck`. Severity L1 is found, so no new severity card. Existing cards may remain from earlier runs. | Four new cards assumed despite severity already found, or found L1 treated as level zero. |
| L6 | Open a due card, think of the safety question, reveal it, and rate **Good**. | Question, answer, and explanation match the case. A new stage-0 card advances to stage 1, due next day, with +3 review XP. | Reveals another patient's facts, remains due today after Good, or increases XP merely by opening the card. |
| L7 | Inspect weak areas after a deliberately incomplete run. Select **Practise my weak spots**. | Uses up to three weakest observed history/communication areas. Shows writing state, then a generated patient when successful. **Choose voice or format first** returns to picker with the new patient selected and “made for you”. | Ignores the displayed focus, no recoverable error on generation failure, or changes the original case. |
| L8 | Select **Choose voice or format first**, choose mode/format, and start the generated patient. End and inspect its Learn entry. | Correct generated patient and chosen settings. Default direct **Start interview** from Learn uses Text, so use the picker route when testing Voice/format. | Silently starts Frank instead, ignores selected format, or loses the generated-patient identity. |

Executing L7 generates a new case through the app. For a read-only UI rehearsal, stop after inspecting the control and mark generation N/A. This authoring task did not execute it. Generated facts are not specified in the three source cases; observe and validate that new case separately.

Review intervals are 1, 3, 7, 14, and 30 days after the initial due-today stage, with rating-dependent progression. Again/Hard/Good/Easy awards 1/2/3/3 XP. Do not alter the machine clock for this test. Record future due dates and inspect them on the appropriate day. Learn progress lives in browser storage. Sources: [learner.ts](../../src/engine/learner.ts), [learner-store.ts](../../src/web/learner-store.ts), and [Learn.tsx](../../src/web/pages/Learn.tsx).
