import { loadRegistry } from '../engine/registry';

/** npm run validate: checks every case and persona file against the schema and the lint rules. */
const reg = loadRegistry();
for (const [id, c] of reg.cases) {
  const levels = c.facts.reduce((a, f) => a + f.levels.length, 0);
  console.log(`case ${id}: ${c.facts.length} facts, ${levels} levels, reviewed=${c.reviewed}, native persona ${c.nativePersona}`);
}
console.log(`personas: ${[...reg.personas.keys()].join(', ')}`);
if (reg.problems.length) {
  console.error(`\n${reg.problems.length} problem(s):\n  ${reg.problems.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll cases valid.');
