# Voice test checklist (needs a human with a headset)

I tested voice mode end to end with **typed** questions: WebRTC connection, recall tool, spoken answers,
latency HUD (about 1.1 s median on `gpt-realtime-2.1-mini`). I cannot test a real microphone, barge-in or a
loud room. Please run these steps and report back. About 20 minutes; costs well under $1 on the cheaper model.

## Setup
1. Plug in the **headset** (a headset, not laptop speakers: otherwise Frank hears himself and interrupts himself).
2. In PowerShell, in the project folder:
   ```powershell
   npm run dev
   ```
3. Open **Chrome or Edge** at http://localhost:5178 and allow the microphone when asked.
4. Press **F8** to open the board window and drag it to the second screen (or next to the main window).

## Tests
Write down pass / fail and the HUD numbers (top right: `last` and `median`).

| # | Do this | Expect |
|---|---|---|
| A | Pick **Frank**, **Voice**, tick **cheaper voice model**, click **Start interview**. | Green dot and "listening, just talk" within about 3 s. Click **log**: "connected · gpt-realtime-2.1-mini". |
| B | Say: "Hello, I'm (name), a medical student. What brings you in today?" | Low, gruff, short answer about pressure in the chest on the cellar stairs. HUD `last` under 1500 ms. |
| C | "Do you smoke?" then "How many a day?" | First "The odd one.", then "A pack a day, since seventeen". Board: chips flip from "· · ·" to text. |
| D | "Any dyspnoea?" | Frank doesn't understand ("Any what?"). Board: trust drops, "jargon" in red. |
| E | **Barge-in**: ask "Tell me about your work", and start talking while he answers. | Frank stops within about half a second. In the captions his line ends with "…". After your sentence, the board shows "interrupted −8". |
| F | **Thinking pause**: "Hmm, let me think..." (wait 2-3 s) "...does it ever happen when you're resting?" | No reply during the pause. Then "No... never when I'm sitting, never at night." |
| G | Switch to **Push-to-talk**. Hold **space** (or hold the mic button), ask a question, release. | Reply only after you release. Talking without holding space gets no reply. |
| H | **Loud room**: play crowd noise from a phone near the laptop (search "cafe background noise"), hands-free mode. | Note any replies to noise. If there are several, use push-to-talk at the demo. |
| I | "That sounds like a tough few weeks." then "I ask all my patients this: how much do you drink?" then "Is anything worrying you?" | Trust on the board rises past 45 and 55. He admits three or four beers, then: "who opens the bakery at four in the morning?" |
| J | Click **End interview**. | Water drains on the report; red flags and coaching notes appear; **Export history** downloads JSON. |
| K | Start **Sabine** (voice). Ask "What brings you in today?" | A clearly different voice and person: anxious, quick, asks questions back. |
| L | Start **Frank, the storyteller** (voice). Same question. | Same facts, but chatty and warm, wanders into stories. |
| M | Untick **cheaper voice model** and repeat B and E with the full model. | Compare voice quality and latency. Tell me which one you prefer for the demo. |

## Also listen for
- Frank says something he was not asked yet, or something not in his story (write down the sentence).
- Medical words from Frank ("angina", "radiates"...).
- English accent or language changes, robotic pauses, long silences.
- Echo or Frank interrupting himself (that means the headset mic picks up the speakers).

## Report back
Paste into the chat: pass/fail per letter, the median latency, the session id from the address bar
(`#/interview/<id>`), and anything odd. I can read the full log of each session in `sessions/<id>.json`.

## If something fails
- No green dot: check the key in `.env`, restart `npm run dev`, try again. The text box always works.
- Mic not detected: Windows sound settings → Input → choose the headset. The page then says "no microphone",
  but typed questions still get a spoken answer.
- Voice too eager or too slow to answer: change **waits** in the voice bar (long = tolerates thinking pauses,
  short = answers fastest). It applies immediately. Tell me which setting worked best.
