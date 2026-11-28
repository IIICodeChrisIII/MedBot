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
   For now the deploy runs from git hooks on the demo laptop (`scripts/auto-deploy.mjs`, enabled with
   `npm run hooks`, log in `.git/vercel-deploy.log`): a push from there deploys, and a pull there deploys what
   colleagues pushed. On another machine, enable the hooks only if the Vercel CLI is logged in there.
5. **Never** force-push `main`, rewrite pushed history, or commit secrets. `.env`, `.access-code` and
   `sessions/` are git-ignored; keep it that way, and never print the OpenAI key.

## Avatar minutes: be very sparing

The patient's live face (Anam, `ANAM_API_KEY`) runs on free accounts with **30 minutes per person in total**, and
they are kept for the presentation. One account is already used up.

- **Do not start face sessions** to test or verify anything unless a human explicitly asks for it in this session.
  Test voice mode with the face switched off; test face code with the fakes in `tests/face.test.ts`.
- The face is **off by default** in every browser (`medbot.faceOn` in localStorage; the "patient face" box on the
  picker and the "face" box in the voice options). Never make it default to on, and never switch it on in a test
  browser.
- Every open interview with the face on uses minutes, even while nobody talks. If a human asks you to test the face,
  keep it under a minute and end the interview right after.
- Changing to a colleague's account: they put their own `ANAM_API_KEY` into `.env` themselves (never paste keys into
  chat) and, for the live site, run `node scripts/vercel-env.mjs` and redeploy.

## Project notes

- Windows: PowerShell blocks npm's `.ps1` launchers, so call tools through node, for example
  `node node_modules/vercel/dist/vc.js`.
- Dev server: `npm run dev`, then open http://localhost:5178.
- The app is called **MedBot**. "Frank" is one of the patient cases (the baker); internal ids such as
  `cases/frank.json` and the `frank.*` localStorage keys keep that name on purpose.
