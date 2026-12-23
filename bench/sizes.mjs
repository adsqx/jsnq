import { build, version } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { parseStores } from './stores.mjs';

const stores = parseStores(process.argv.slice(2));
if (!stores.length) throw new Error('Provide at least one framework:label=repository-path');
const results = [];
for (const {
  dir,
  pkg,
  description: { label },
} of stores) {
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
      // Ignore local tsconfig paths. Angular's adapter must register the distribution singleton.
      tsconfigRaw: { compilerOptions: {} },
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
const candidates = stores.map(({ description }) => description);
console.log(JSON.stringify({ esbuild: version, candidates, results }, null, 2));
