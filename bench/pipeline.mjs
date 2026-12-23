import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { options, measure } from './measure.mjs';
import { parseStores, setup } from './stores.mjs';
import { storeStages } from './store-stages.mjs';

const args = process.argv.slice(2);
const settings = options(args);
const specs = parseStores(args);
const stages = new Map();
function add(stage, label, build) {
  if (!stages.has(stage)) stages.set(stage, []);
  stages.get(stage).push({ label, build });
}
const comparison = args.includes('--compare');
if (comparison || specs.some((s) => s.framework === 'solid')) {
  assert(
    process.execArgv.some((arg) => arg === '--conditions=browser' || arg === '-C=browser'),
    'Use node --conditions=browser so Solid observers are active',
  );
}
const stores = await Promise.all(specs.map(setup));
if (comparison) stores.push(...(await import('./references.mjs')).references);
assert.equal(new Set(stores.map((s) => s.label)).size, stores.length, 'Duplicate candidate name');
for (const store of stores) storeStages(add, store, settings.config);
if (args.includes('--engine') || !stores.length) {
  const { engineStages } = await import('./engine-stages.mjs');
  engineStages(add, settings.config);
}
const results = await measure(stages, settings);
const metadata = {
  node: process.version,
  v8: process.versions.v8,
  cpu: cpus()[0]?.model,
  platform: process.platform,
  arch: process.arch,
  flags: process.execArgv,
  config: settings.config,
  candidates: stores.map(({ create, ...description }) => description),
};
if (settings.jsonl) {
  for (const row of results) console.log(JSON.stringify({ ...metadata, ...row }));
} else {
  console.log(JSON.stringify({ ...metadata, results }, null, 2));
}
