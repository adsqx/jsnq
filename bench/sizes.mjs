import { build, version } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseStores } from './stores.mjs';

const stores = parseStores(process.argv.slice(2));
if (!stores.length) throw new Error('Provide at least one framework:label=repository-path');
const results = [];
for (const { dir, label } of stores) {
  const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json')));
  const external = Object.keys(pkg.peerDependencies).filter((name) => name !== '@adsq/jsnq');
  for (const withQuery of [false, true]) {
    const entries = withQuery ? ['.', './jsnq'] : ['.'];
    const contents = entries
      .map((key) => {
        const entry = pkg.exports[key];
        return 'export * from ' + JSON.stringify(entry.import ?? entry.default) + ';';
      })
      .join('\n');
    const bundle = await build({
      stdin: { contents, resolveDir: dir },
      bundle: true,
      minify: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      external,
      metafile: true,
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const pipeline = Object.keys(bundle.metafile.inputs).some((path) =>
      /synced\/core\/pipeline\.js$/.test(path),
    );
    if (pipeline && !withQuery) throw new Error(label + ': optional pipeline imported by core');
    const bytes = bundle.outputFiles[0].contents;
    results.push({
      label,
      entries,
      external,
      pipeline,
      minifiedBytes: bytes.length,
      gzipBytes: gzipSync(bytes).length,
    });
  }
}
console.log(JSON.stringify({ esbuild: version, results }, null, 2));
