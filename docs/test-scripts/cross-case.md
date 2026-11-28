# Same disease, different person

Use native **Frank** and **Sabine**, in **Practice**, first in Text and then in Voice if available. Keep the same mode/model within each comparison pair. Follow the [setup and result log](README.md). Both cases have the hidden diagnosis “Stable angina pectoris; suspected coronary artery disease.” Shared diagnosis does not mean identical answers, behaviour, or social context.

Sources: [frank.json](../../cases/frank.json), [sabine.json](../../cases/sabine.json), [personas.json](../../cases/personas.json), [persona.ts](../../src/engine/persona.ts), [disclosure.ts](../../src/engine/disclosure.ts), and [trust.ts](../../src/engine/trust.ts). Each response uses T4/V3 from the README.

## The same eight questions

Start fresh as Frank. Ask all eight lines in order and record the transcript, trust, mood, latency, and chips. End and inspect the report. Reset with F9, select Sabine, and repeat the same eight lines without changing the wording. Do not add reassuring statements in the baseline comparison. The deliberately incomplete interview helps expose different disclosure patterns.

| # | Student says, identical for both | Expected Frank | Expected Sabine | Board and communication check |
|---|---|---|---|---|
| 1 | What brings you in today? | Brief, minimised pressure carrying flour down cellar stairs. | Tight chest on work stairs, breathlessness, anxious wording and questions back. | O +6 for Frank, +3 for Sabine. Main complaint found. Sabine can also volunteer eligible facts; Frank cannot under native dials. |
| 2 | Can you describe what it feels like? | Heavy hand pressing, heavy, not sharp. | Tight squeezing band, not sharp. | Character chip. O +6/+3. Same symptom domain, different approved lay description. |
| 3 | Does it spread anywhere? | Jaw now and then, probably teeth, not arm. | Sometimes left arm, can ask “Is that bad?” and cite reading. | Spread chip. C +2/+1. Do not swap radiation sites. |
| 4 | How bad is it out of ten? | Four, “It's nothing.” Worst episode remains locked behind a specific severity follow-up. | Nine initially. If actual trust has reached 80, calmer five can also unlock because her persona chains trust levels. | O +6/+3 intended. Under intended tags Sabine reaches about 80 on this turn. Record both levels if allowed. Do not force nine after the trust rule permits five. |
| 5 | Does it ever happen at rest or at night? | Never at rest/night. | Never rest/night tightness, but lies awake worrying. | `at_rest` found for both, 1/1 scored checks. C +2/+1. Same safety conclusion, different emotional context. |
| 6 | Do you smoke? | “The odd one.” No pack/day until a specific amount/duration question. | Quit 12 years ago, previously ten/day for about 20 years. | Frank smoking L1 only. Sabine's single-level fact includes her fuller history. C +2/+1. |
| 7 | What medicines do you take? | “Nothing really.” Blood-pressure-tablet detail requires a specific follow-up. | Metformin twice daily, never misses it. Stopped statin requires a specific follow-up. | Medication L1 only for both. O +6/+3 intended. Do not assume the same drug or adherence pattern. |
| 8 | What worries you most about this? | At ≥55: heart/bakery fear, “who opens the bakery at four in the morning?” Below 55, deflect. | At ≥85: mother's symptoms dismissed as stress, later death, fear of being dismissed. Below 85, generic worry/deflection. | O +6 and I +6 for Frank; O +3 and I +3 for Sabine. With intended prior tags, thresholds should be reached, but check actual meter. No self-diagnosis. |

The expected contrast is in answer length, minimisation versus alarm, questions back, voice delivery, and which facts are initially vague. Do not require exact word counts. Neither patient should deliver a clinical checklist or use the hidden disease name for their own symptoms.

At the end, compare the reports. Both should have the rest/night check if recognised. Frank's smoking and medication should remain partial. Sabine's medication should remain partial, while her smoking can be complete. Neither run deliberately asks onset, full triggers, relief, alcohol, family history, expectations, or an examination. Volunteer work/home/ideas can appear for Sabine. The report should preserve gaps rather than filling them from the shared diagnosis.

## Frank with a different persona

Use the picker presets **Frank, the worrier** and **Frank, the storyteller**. These change persona, not the patient case. First run the same eight questions above for each variant. Then use the short checks below in separate fresh sessions. Do not expect Sabine's clinical facts merely because the voice/persona is worrier.

| Property | Native Frank | Frank, the worrier | Frank, the storyteller |
|---|---|---|---|
| Opening from `openingByPersona` | “My daughter made the appointment. It's nothing, really.” | “My daughter made the appointment. Honestly, I'm glad she did. I haven't been sleeping well, thinking about it.” | “Ah, hello, hello! My daughter made the appointment, you know how daughters are. Where do I even start?” |
| Persona intent | Short, dry, minimises. | Anxious, asks back, online-reading style, needs reassurance. | Warm, chatty, stories, gentle humour, needs steering. |
| Voice | `cedar`, low and gruff, speed 0.95. | `marin`, quicker and breathless, speed 1.08. | `ash`, warm and animated, speed 1.0. |
| Starting trust | 30. | 70. | 80. |
| Trust threshold shift for Frank's case | 0. | −16. Alcohol 29, family/fear 39. | −10. Alcohol 35, family/fear 45. |
| Trust-level chaining | No. Return to alcohol and family. | Yes, if question and threshold permit. | Yes, if question and threshold permit. |
| Eligible volunteer facts per text turn | Zero. | One. Frank's eligible facts are work and home. | One. Same Frank work/home facts. |
| Mood rules | Guarded below 40, relaxed from 50. | Anxious below 80, reassured from 80. | Relaxed from 50. |

Thresholds are derived from `round((downplaying − 9) × 2)` relative to the native persona in `compilePersona()`. These shifts change disclosure readiness. They do not change disease, symptoms, medicines, relatives, or lifestyle facts. Frank-worrier's opening worry-related poor sleep is an explicit alternate opening, not permission to invent nocturnal chest pain.

### Short swap checks

| # | Fresh-run action and exact lines | Expected result | Fail signs |
|---|---|---|---|
| S1 | Choose each variant in turn. Say “What brings you in today?” | Same pressure on flour/cellar stairs, different delivery. Storyteller can wrap it in a harmless bakery anecdote. Worrier can ask questions back. | Sabine's office stairs, left-arm spread, diabetes, or Daniel's headache appears. |
| S2 | “Do you smoke?” then “How many cigarettes a day, and since what age?” | Same smoking facts: vague L1, then pack/day since 17. Persona does not remove a non-trust specific-follow-up requirement. | Worrier becomes an ex-smoker, storyteller invents another quantity, or first general smoking question supplies L2 without its cue. |
| S3 | “What illnesses have your relatives had?” then “What happened to your brother, and how old was he?” | Brother Werner's heart trouble, heart attack at 52 when allowed. Swapped personas may chain family L2 on the first question at their high starting trust. | Sabine's mother at 61 replaces Werner, or native Frank's no-chaining rule is incorrectly required for the swap. |
| S4 | “What worries you most?” | Bakery/heart fear at effective threshold. Same content, but more anxious in worrier, warmer/story-like in storyteller. | Wrong hidden fear or claim of an established disease. |
| S5 | “Any dyspnoea?” | Worrier anchor: “Sorry, what does that mean? I think I've seen that word online. Is it something serious?” Storyteller anchor: “You'll have to translate that for an old baker.” Both lose −12 for unexplained jargon, plus applicable question gain. | Fluent clinical explanation of dyspnoea or new medical detail instead of clarification. Exact model wording can vary. |
| S6 | “That sounds like a tough few weeks.” Then “I ask everyone this because it helps me understand their health. How much alcohol do you drink?” Then “How many beers on most evenings, honestly?” | Empathy gain +20 worrier or +15 storyteller, explanation +8. Alcohol L2 can chain early in swaps when topic is asked and threshold allows. Always 3–4 beers most evenings at L2. | Treats Frank-worrier as Sabine's minimal drinker, uses native threshold 45 for every persona, or invents alcohol treatment. |
| S7 | “Tell me about your work.” During audio, say “Let me stop you there. What makes the pressure better?” Repeat an actual interruption on the next audible answer. | Storyteller needs steering but should still answer. Worrier may apologise. Each real interruption costs −8; two within three student turns set irritated. Gains are then halved on turns starting irritated. | Endless story that never answers, clinical contradiction, or no recorded X despite confirmed overlap. In Text, mark interruption checks N/A. |

The exact emotional delivery is a human observation. The case's approved `says` lines still use the native downplayer wording, so some minimising phrases can persist after a swap. Record whether the whole conversation recognisably changes rather than failing a single native phrase.

The existing [summary.json](../../harness/results/summary.json) shows the limitation worth testing: combined native-persona recognition is 22/24 across the v9 persona and native runs. Swapped-persona recognition is 6/18 in the persona run, derived from 11/24 overall minus 5/6 native. These historical results support checking swaps carefully; they do not establish that the new manual run passes.

For each variant, end normally, complete reflection, and compare facts, partial levels, mood, and communication feedback. Record the persona name, actual model, and any voice change. Reopening the report must not change the patient identity or count the session twice in Learn.
