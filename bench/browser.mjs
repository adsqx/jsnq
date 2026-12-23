// Bundle local builds. No framework, browser client or harness is part of JSNQ's published entry.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { options, summarize } from './measure.mjs';
import { parseStores } from './stores.mjs';

const args = process.argv.slice(2);
const { config, filters, profile, jsonl } = options(args);
assert(!profile && !jsonl && !args.includes('--engine'), 'Use pipeline.mjs for --profile, --engine and --jsonl');
const specs = parseStores(args);
const compare = args.includes('--compare');
assert(specs.length || compare, 'Provide a store or --compare');
const cpu = Number(process.env.CPU_RATE || 1);
assert(Number.isFinite(cpu) && cpu >= 1 && cpu <= 20, 'Expected CPU_RATE between 1 and 20');
const quote = JSON.stringify;

async function bundle(contents, resolveDir = import.meta.dirname) {
  const result = await build({
    stdin: { contents, resolveDir },
    // Ignore checkout-only path aliases so a self import always binds the built entry.
    tsconfigRaw: { compilerOptions: {} }, metafile: true,
    bundle: true, minify: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  for (const input of Object.keys(result.metafile.inputs)) {
    assert(!/signal-store\/src\//.test(input), 'Source and distribution mixed: ' + input);
  }
  return result.outputFiles[0].text;
}

// Resolve a candidate's own framework and JSNQ exactly as the production entry would.
const bundles = await Promise.all(specs.map(({ dir, root, adapter, description }) => {
  const { framework } = description;
  const engine = framework === 'angular'
    ? "import '@angular/compiler'; import * as engine from '@angular/core';"
    : framework === 'solid' ? "import * as engine from 'solid-js';" : 'const engine = undefined;';
  return bundle(`
    ${engine}
    import * as lib from ${quote(root)};
    import * as adapter from ${quote(adapter)};
    import where from '@adsq/jsnq/operators/where';
    import update from '@adsq/jsnq/operators/update';
    import { createDriver } from ${quote(import.meta.dirname + '/drivers.mjs')};
    globalThis.candidates.push(createDriver(${quote(description)}, lib, adapter, engine, where, update));
  `, dir);
}));
const runner = await bundle(`
  import { storeStages } from './store-stages.mjs';
  import { collect } from './sampling.mjs';
  ${compare ? "import { references } from './references.mjs'; globalThis.candidates.push(...references);" : ''}
  const config = ${quote(config)};
  const stages = new Map();
  function add(name, label, build) {
    if (!stages.has(name)) stages.set(name, []);
    stages.get(name).push({label, build});
  }
  for (const candidate of globalThis.candidates) storeStages(add, candidate, config);
  globalThis.listStages = () => [...stages.keys()];
  globalThis.sampleStage = name => {
    const group = stages.get(name);
    const samples = collect(group, config);
    return group.map(({label}, i) => ({label, samples: samples[i]}));
  };
`);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  // An isolated local page gives performance.now() sufficient resolution for short stages.
  const origin = 'http://localhost/';
  await page.route('**/*', route => route.request().url() === origin
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html>', headers: {
        'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
      } })
    : route.abort());
  await page.goto(origin);
  await page.evaluate(() => { globalThis.candidates = []; });
  for (const source of [...bundles, runner]) await page.evaluate(source);
  const candidates = await page.evaluate(() => globalThis.candidates.map(({ create, ...description }) => description));
  assert.equal(new Set(candidates.map(x => x.label)).size, candidates.length, 'Duplicate candidate name');
  const stages = await page.evaluate(() => globalThis.listStages());
  for (const stage of filters) assert(stages.includes(stage), 'Unknown or unavailable stage ' + stage);
  const results = [];
  for (const stage of stages) {
    if (filters.size && !filters.has(stage)) continue;
    const series = await page.evaluate(name => globalThis.sampleStage(name), stage);
    for (const { label, samples } of series) results.push({ stage, label, ...summarize(samples) });
  }
  console.log(JSON.stringify({ browser: browser.version(), cpuRate: cpu,
    isolated: await page.evaluate(() => globalThis.crossOriginIsolated), config, candidates, results }, null, 2));
} finally {
  await browser.close();
}
