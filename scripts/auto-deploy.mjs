#!/usr/bin/env node
/**
 * Deploy main to Vercel production, in the background, whenever main reaches GitHub from this machine.
 *
 * - pre-push hook: you push main; once GitHub has the commit, it is deployed.
 * - post-merge hook: `git pull` brings in commits a colleague pushed; they are deployed too.
 * Enable the hooks once per clone with `npm run hooks` (needs the Vercel CLI logged in on that machine).
 * Not needed once the Vercel project is connected to the GitHub repo: then remove the hooks
 * (`git config --unset core.hooksPath`) so nothing deploys twice.
 *
 * Returns at once. The background job type-checks and runs the tests, then deploys exactly the files of the
 * commit (not uncommitted edits). A newer commit waits for a running deploy and then wins.
 *
 *   node scripts/auto-deploy.mjs --now     deploy the current commit now, whatever the branch
 *   MEDBOT_NO_DEPLOY=1 git push ...        push without deploying
 *   log: .git/vercel-deploy.log
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const root = git('rev-parse', '--show-toplevel');
const gitDir = path.resolve(root, git('rev-parse', '--git-dir'));
const logFile = path.join(gitDir, 'vercel-deploy.log');
const lockFile = path.join(gitDir, 'vercel-deploy.lock');
const BRANCH = 'main';
const [mode, shaArg, branchArg, awaitArg] = process.argv.slice(2);

function startJob(sha, branch, awaitRemote) {
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--run', sha, branch, awaitRemote ? 'await-remote' : ''], {
    cwd: root,
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  child.unref();
  console.log(`[deploy] ${sha.slice(0, 7)} goes to Vercel production in the background (log: .git/vercel-deploy.log)`);
}

if (mode !== '--run') {
  // Hook (or --now): start the background job and return.
  if (process.env.MEDBOT_NO_DEPLOY === '1') process.exit(0);
  if (mode === '--now') {
    startJob(git('rev-parse', 'HEAD'), '', false);
  } else if (mode === 'pre-push') {
    // stdin: "<local ref> <local sha> <remote ref> <remote sha>" per pushed ref.
    const lines = fs.readFileSync(0, 'utf8').split('\n').map((l) => l.trim().split(/\s+/));
    const main = lines.find((l) => l[2] === `refs/heads/${BRANCH}` && l[1] && !/^0+$/.test(l[1]));
    if (main) startJob(main[1], BRANCH, true);
  } else if (mode === 'post-merge') {
    // A pull on main brought in pushed commits: deploy them (only if this is exactly what GitHub has).
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
    let upstream = '';
    try {
      upstream = git('rev-parse', `origin/${BRANCH}`);
    } catch {
      /* no remote */
    }
    const head = git('rev-parse', 'HEAD');
    if (branch === BRANCH && head === upstream) startJob(head, BRANCH, false);
  }
  process.exit(0);
}

// ---------------------------------------------------------------- background job

const sha = shaArg;
const short = sha.slice(0, 7);
const say = (msg) => console.log(`${new Date().toISOString()} [${short}] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function takeLock() {
  const until = Date.now() + 20 * 60_000;
  for (;;) {
    try {
      fs.writeFileSync(lockFile, `${process.pid} ${sha}\n`, { flag: 'wx' });
      return true;
    } catch {
      // A lock older than 20 minutes is left over from a crashed job.
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs > 20 * 60_000) fs.rmSync(lockFile, { force: true });
      } catch {
        /* gone already */
      }
      if (Date.now() > until) return false;
      await sleep(3000);
    }
  }
}

function step(name, cmd, args, cwd) {
  say(`${name}…`);
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  if (r.status !== 0) {
    say(`${name} FAILED (exit ${r.status ?? r.error?.message})\n${output.split('\n').slice(-40).join('\n')}`);
    return null;
  }
  return output;
}

async function main() {
  say(`deploy requested${branchArg ? ` (commit on ${branchArg})` : ' (by hand)'}`);
  if (!(await takeLock())) return say('another deploy has been running for 20 minutes; giving up');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `medbot-deploy-${short}-`));
  try {
    // Pushed from here: wait until GitHub really has the commit (the push may still fail).
    if (awaitArg === 'await-remote') {
      const until = Date.now() + 120_000;
      const remoteSha = () => {
        try {
          return (git('ls-remote', 'origin', `refs/heads/${branchArg}`).split(/\s+/)[0] ?? '').trim();
        } catch {
          return '';
        }
      };
      while (remoteSha() !== sha) {
        if (Date.now() > until) return say('skipped: the push did not reach GitHub within 2 minutes');
        await sleep(4000);
      }
    }
    // A newer commit on the branch deploys itself: skip this one.
    if (branchArg && git('rev-parse', branchArg) !== sha) return say(`skipped: ${branchArg} has moved on to a newer commit`);

    // Checks run in the repository (which has node_modules); note it if uncommitted edits are mixed in.
    if (git('status', '--porcelain', '--untracked-files=no')) say('note: uncommitted edits present; checks include them, the deploy does not');
    const node = process.execPath;
    if (step('type check', node, [path.join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', '.'], root) == null) return;
    if (step('tests', node, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run'], root) == null) return;

    // Deploy exactly the committed files.
    const tar = path.join(tmp, 'src.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', tar, sha], { cwd: root });
    const dir = path.join(tmp, 'src');
    fs.mkdirSync(dir);
    // Relative path: Git Bash's GNU tar reads "C:\..." as a remote host.
    if (step('unpack', 'tar', ['-xf', path.relative(dir, tar)], dir) == null) return;
    // vercel.json names api/index.js, which is git-ignored: build it like `npm run build:api` before uploading.
    const buildApi = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts['build:api'].split(/\s+/);
    if (buildApi[0] !== 'esbuild') return say(`unexpected build:api script: ${buildApi.join(' ')}`);
    if (step('build api', node, [path.join(root, 'node_modules/esbuild/bin/esbuild'), ...buildApi.slice(1)], dir) == null) return;
    fs.mkdirSync(path.join(dir, '.vercel'), { recursive: true });
    fs.copyFileSync(path.join(root, '.vercel/project.json'), path.join(dir, '.vercel/project.json'));
    const out = step('vercel deploy --prod', node, [path.join(root, 'node_modules/vercel/dist/vc.js'), 'deploy', '--prod', '--yes', '--cwd', dir], root);
    if (out == null) return;
    const urls = out.match(/https:\/\/[^\s]+/g) ?? [];
    say(`DEPLOYED ${urls.slice(-2).join(' ')}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(lockFile, { force: true });
  }
}

main().catch((e) => say(`FAILED: ${e?.stack ?? e}`));
