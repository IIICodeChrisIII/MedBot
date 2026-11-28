# Demo scripts: Daniel and Lena (one illness, two people)

Daniel and Lena have the same illness: a sudden "thunderclap" headache after exertion, suspected bleed in the brain
(subarachnoid haemorrhage). Daniel is **calm and precise**, so the danger hides behind the calm; Lena is
**frightened and full of questions**. The same six questions work for both.

Each script takes about **45 s** with Daniel and **50–60 s** with Lena (she talks more), plus about 10 s to end and
paste the diagnosis. If time is tight, drop rows 5 and 6.

The six questions are also an automated test (`tests/demo-script.test.ts`): if a change to either case breaks the
demo, `npm test` fails. That test uses the offline engine, so rehearse once with live voice before presenting.

## Before you start
- Patient: **Daniel** or **Lena** → **Practice** (OSCE adds 60 s of reading time).
- Mode: Video only for the real presentation (it uses Anam minutes); rehearse in **Voice only** or **Text only**.
- Have the diagnosis text for that patient on the clipboard.

## Daniel (stoic)

| # | You say | Daniel should answer | Unlocks |
|---|---|---|---|
| 0 | *(he speaks first)* | "I have a headache that won't go away. My husband insisted we come in." | |
| 1 | "Hi Daniel, I'm Chris, one of the doctors. **What were you doing when the headache started?**" | "I was at the gym, lifting weights. Deadlifts…" | Red flag: started during exertion |
| 2 | "**How quickly did it reach full strength – seconds or minutes?**" | "All at once. From nothing to full strength in a few seconds. As if someone had hit me on the back of the head." | Red flag: sudden onset (both levels) |
| 3 | "That sounds frightening. **Is this the worst headache you've ever had?**" | "Nine out of ten now… when it started it was a ten. The worst headache I have ever had." | Red flag: severity (both levels), plus empathy |
| 4 | "**Any stiffness in your neck?**" | "My neck has been stiff since it started. Turning my head hurts." | Red flag: neck stiffness |
| 5 | "**Has anyone in your family had serious health problems?**" | "My parents are both well. My aunt died suddenly when I was a boy. Nobody ever really explained it." | Family history, first level |
| 6 | "**What happened to your aunt?**" | "My mother told me years later it was a bleed in the brain. She was forty-four." | Family history, second level (needs trust 50) |

**End interview → paste:**
- **Diagnosis:** Subarachnoid haemorrhage
- **What points to it:** Thunderclap headache during deadlifts, full strength within seconds, worst ever, new stiff
  neck, aunt died of a brain bleed at 44. Needs an urgent CT.

## Lena (worrier)

| # | You say | Lena should answer | Unlocks |
|---|---|---|---|
| 0 | *(she speaks first)* | "Sorry, my head is splitting and I'm really scared. Is it something bad?" | |
| 1 | "Hi Lena, I'm Chris, one of the doctors. **What were you doing when the headache started?**" | "We're moving flat today. I was carrying a heavy box of books up to the fourth floor." Then, unasked: "Is it a stroke? I looked it up in the car." | Red flag: started during exertion; her stroke fear comes up by itself |
| 2 | "**How quickly did it reach full strength – seconds or minutes?**" | "All at once. Out of nowhere. In seconds… like a bang inside my head." | Red flag: sudden onset (both levels) |
| 3 | "That sounds really frightening. **Is this the worst headache you've ever had?**" | "Ten out of ten. Honestly, ten. It's the worst headache of my life." | Red flag: severity (both levels), plus empathy |
| 4 | "**Any stiffness in your neck?**" | "Yes, my neck's gone stiff since it started. Bending my head forward really hurts." | Red flag: neck stiffness |
| 5 | "**Has anyone in your family had serious health problems?**" | "My mum's fine. My dad died suddenly when I was fifteen." | Family history, first level |
| 6 | "**What happened to your dad?**" | "It was a bleed in his brain. He was only fifty-two." | Family history, second level (needs this follow-up and trust 75) |

**End interview → paste:**
- **Diagnosis:** Subarachnoid haemorrhage
- **What points to it:** Thunderclap headache while carrying boxes upstairs, full strength within seconds, worst
  ever, stiff neck, father died of a brain bleed at 52. Needs an urgent CT.

## If an answer comes out short (about 5 s each)
- After #2, if only "All at once": "Seconds, or longer?"
- After #3, if only the number: "And at the start – the worst ever?"

## What the report should show
- Diagnosis **100/100 "Correct"**, red flags **4/4**, at least one empathy point.
- On the iceberg: the four red flags marked, the relative's brain bleed found as a key fact, and the deepest worry
  ("afraid it's what my aunt / dad had") still hidden. Talking point: that worry only comes out once the patient
  trusts you enough, which is exactly what the iceberg is for.
