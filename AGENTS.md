# Agent guide (MedBot)

Rules for every coding agent working in this repository (Claude Code, Codex, Cursor and others) and for the
people driving them. Read `README.md` for what MedBot is and how to run it, and `docs/progress.md` for the
current status and what is left.

Repository: https://github.com/IIICodeChrisIII/MedBot (private). Live site: https://frank-virtual-patient.vercel.app

## Git: pull first, push after every feature

1. **At the start of every session, pull** before you read or change anything:
   `git pull --ff-only`. Claude Code does this by itself (a SessionStart hook in `.claude/settings.json`); other
   agents must run it themselves. If the pull fails because of local changes, commit them (or `git stash`), then
   `git pull --rebase` and continue.
2. **Work on `main`.** This team does not use feature branches or pull requests. Keep commits small: one feature
   or fix per commit, with a clear message that says what changed and why.
3. **After every finished feature or fix, push.** In this order:
   1. `npm run typecheck` and `npm test` pass.
   2. Update `docs/progress.md` if the feature changes what the app does.
   3. Commit.
   4. `git pull --rebase` (resolve conflicts if there are any, then run the tests again).
   5. `git push origin main`.

   Do not end a session with finished work that is not pushed: your colleagues pull at the start of theirs.
4. **Every push to `main` goes live.** `main` is deployed to Vercel production automatically, so only push work
   that passes the checks. Work in progress stays uncommitted (or in a local commit you have not pushed yet).
   GitHub Actions (`.github/workflows/deploy.yml`) deploys every push to `main` once the repository has the
   `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` secrets (until then its runs skip the deploy).
   Until that works, the deploy runs from git hooks on the demo laptop (`scripts/auto-deploy.mjs`, enabled with
   `npm run hooks`, log in `.git/vercel-deploy.log`): a push from there deploys, and a pull there deploys what
   colleagues pushed. On another machine, enable the hooks only if the Vercel CLI is logged in there.
5. **Never** force-push `main`, rewrite pushed history, or commit secrets. `.env`, `.access-code` and
   `sessions/` are git-ignored; keep it that way, and never print the OpenAI key.

## Avatar minutes: be very sparing

The patient's live face (Anam, `ANAM_API_KEY`) runs on free accounts with **30 minutes per person in total**, and
they are kept for the presentation. One account is already used up.

- **Do not start face sessions** to test or verify anything unless a human explicitly asks for it in this session.
  Test voice mode with the face switched off; test face code with the fakes in `tests/face.test.ts`.
- Since Sun 29 Nov (team decision for the pitch) **Video is the default** on the picker (`medbot.mode`; the small
  switch Video · Voice only · Text only), so a new browser that presses Start uses Anam minutes. People rehearsing
  pick **Voice only**. Agents: before starting any interview in a test browser, set it to Voice only or Text only
  (`localStorage.setItem('medbot.mode', 'text')`), and never start one in Video. The "face" box in the interview's
  voice options still switches the face off (`medbot.faceOn`).
- Every open interview with the face on uses minutes, even while nobody talks. If a human asks you to test the face,
  keep it under a minute and end the interview right after.
- Changing to a colleague's account: they put their own `ANAM_API_KEY` into `.env` themselves (never paste keys into
  chat) and, for the live site, run `node scripts/vercel-env.mjs` and redeploy.

## HackaTUM challenge brief (Avelios — VIP: Virtual Interview Patient)

Source: Avelios HackaTUM November 2026 challenge pitch — full slide deck saved at
`docs/avelios-vip-challenge-slides.pdf`. Keep this front of mind before adding or changing anything so we sharpen what
actually wins instead of blindly piling on features.

### What it is for (the problem)

- **Challenge**: *"Give every future doctor a patient to practise on."* Hosted by **Avelios** (AI-native hospital OS;
  over 50% developers and doctors — judges are medically-informed technical people).
- **The bottleneck**: Trained simulated-patient actors are paid by the hour, hard to schedule, and offer only a handful
  of 20-minute slots per student, so students arrive nervous.
- **The goal**: **Practice on demand** — as often as needed, at 11 pm, with no one watching — so medical students can
  practise history-taking and breaking bad news in a live spoken conversation that feels like talking to a person, not
  filling in a form.

### What is evaluated (judging criteria)

*"We judge on how real the conversation feels."*

1. **Naturalness**: Fast responses (low end-to-end latency), flowing turn-taking, and the patient stays in character.
2. **Medical consistency**: Fixed facts up front; no invented symptoms and no contradictory facts, even 15 minutes into
   the conversation.
3. **Personality**: Two patients with the same disease feel distinctly different (anxious, chatty, downplaying, stoic —
   shown through tone, humour, and voice emotion, never stated outright).
4. **A demo that works**: Show someone actually talking to the patient, live at the table or in a backup recording.

### What they want (scope discipline)

*"We want a working patient, not a polished deck."*

- **Must have**:
  - A believable medical background story (symptoms, past illnesses, medication, life story).
  - **In English**: the patient speaks and understands English.
  - A distinct personality, with **emotion in the voice**.
  - A flowing conversation that **reveals facts only when asked**, in **lay language** (*"tightness on the stairs"*, not
    *"exertional angina"* — real patients downplay and hold back until asked specifically).
  - A working demo: live at the table or a recording.
- **Nice to have** (only when they support, never undermine, the core patient):
  - Structured patient-history extraction from the talk.
  - Post-interview feedback for the student (what they covered, missed, and how they communicated).
  - A tool for teachers to create new patients quickly.
  - An avatar or facial expressions.
- **Explicitly not needed** (do not spend time building or over-engineering these):
  - Login, user management, or an over-polished UI.
  - Coverage of every medical speciality.
  - A business plan or pitch slides.

### The hard parts & how to win

*"The hard part is keeping the patient real while the student steers."*

- **Five technical challenges to nail and prove**:
  1. **Latency**: Every stage adds delay; a long pause breaks the illusion — measure each turn end-to-end.
  2. **Selective disclosure**: The patient knows the whole case but reveals facts only when asked, in lay language.
  3. **Consistency**: Zero invented symptoms and zero contradictions, even 15 minutes in.
  4. **Turn-taking**: Students interrupt, pause, think aloud, and change topic mid-sentence.
  5. **Evaluation**: Show the patient behaves correctly beyond one lucky demo run (automated stress tests / metrics).
- **Winning angles** (*"There's more than one way to win"* + *"Surprise us: build something that actually helps students
  practise"*):
  1. **Voice-first realism** — speech in and out, low latency, handles interruptions and pauses.
  2. **Patient engine** — consistent persona that reveals facts only when asked the right questions.
  3. **Feedback coach** — shows what the student covered, missed, and how they communicated.
  4. **Embodiment** — avatar, facial expressions, emotion in the voice.
  5. **Case creator** — tool for teachers to build new patients quickly ("Patient Constructor").
  6. Creative ideas / ML engineering (e.g. patient-history extraction) that genuinely help students practise.
- **Demo survival rules from the pitch**:
  - Speak like a patient (lay phrasing, never textbook diagnoses) and keep the story straight.
  - Watch capped API costs (test cheaply, cache what you can).
  - Plan for a **loud room** (headset mic, push-to-talk default, text fallback, recorded backup video).
  - Cut scope early — decide what not to build.
- **Anti-feature-creep rule for agents**: Before proposing or adding any feature, check which of the four judging
  criteria or five hard problems it directly improves. Never sacrifice conversation realism, response latency, medical
  consistency, evaluation proof, or loud-room demo reliability for extra UI chrome or "not needed" scope.

## Project notes

- Windows: PowerShell blocks npm's `.ps1` launchers, so call tools through node, for example
  `node node_modules/vercel/dist/vc.js`.
- Dev server: `npm run dev`, then open http://localhost:5178.
- The UI is trimmed for the pitch. Team controls (cheaper voice model, offline mode, model label, full proof tables)
  are in a hidden **debug mode**: type `debug` outside a text field, or open `/?debug=1` (`src/web/debug.ts`). Put new
  team-only controls there too, not on the student's screens.
- The app is called **MedBot**. "Frank" is one of the patient cases (the baker); internal ids such as
  `cases/frank.json` and the `frank.*` localStorage keys keep that name on purpose.
