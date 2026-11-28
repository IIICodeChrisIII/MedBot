// Sets the Vercel environment variables for the hosted version from .env, without printing secrets.
//   node scripts/vercel-env.mjs            (uses or creates the access code in .access-code)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { parse } from 'dotenv';

const env = parse(readFileSync('.env'));
const key = env.OPENAI_API_KEY?.trim();
if (!key) {
  console.error('No OPENAI_API_KEY in .env');
  process.exit(1);
}

let code = existsSync('.access-code') ? readFileSync('.access-code', 'utf8').trim() : '';
if (!code) {
  const words = ['stollen', 'cellar', 'flour', 'bakery', 'oven', 'pretzel', 'rye', 'crust'];
  code = `${words[randomInt(words.length)]}-${words[randomInt(words.length)]}-${randomInt(100, 999)}`;
  writeFileSync('.access-code', code + '\n');
}

const vars = {
  OPENAI_API_KEY: key,
  APP_ACCESS_CODE: code,
  OPENAI_TEXT_MODEL: env.OPENAI_TEXT_MODEL?.trim() || 'gpt-6-luna',
  // The patient's face (uses the Anam plan's minutes for every visitor).
  ...(env.ANAM_API_KEY?.trim() ? { ANAM_API_KEY: env.ANAM_API_KEY.trim() } : {}),
  // Live transcript for fast voice answers (needs a key with the Member role).
  ...(env.DEEPGRAM_API_KEY?.trim() ? { DEEPGRAM_API_KEY: env.DEEPGRAM_API_KEY.trim() } : {}),
};
const vc = ['node_modules/vercel/dist/vc.js'];
for (const [name, value] of Object.entries(vars)) {
  for (const target of ['production', 'preview']) {
    const args = [...vc, 'env', 'add', name, target, '--force'];
    if (target === 'preview') args.push('');
    const r = spawnSync(process.execPath, args, { input: value, encoding: 'utf8' });
    const ok = r.status === 0;
    console.log(`${ok ? 'set' : 'FAILED'} ${name} (${target})${ok ? '' : `: ${(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-2).join(' ')}`}`);
  }
}
console.log(`\nAccess code for colleagues is saved in .access-code`);
