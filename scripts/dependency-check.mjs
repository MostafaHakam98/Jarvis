import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { packagingGlobMitigation, mitigatedGlobSource } from './patch-packaging-globs.mjs';
packagingGlobMitigation();
const patchedSource = readFileSync('node_modules/picomatch/lib/parse.js', 'utf8');
assert.equal(mitigatedGlobSource(patchedSource), patchedSource, 'patching is idempotent');
assert.throws(() => mitigatedGlobSource(patchedSource + '\n// changed'), /Unexpected picomatch source/, 'unexpected dependency contents fail closed');
const probe = spawnSync(process.execPath, ['-e', `
  const assert = require('node:assert/strict'), p = require('picomatch');
  for (const glob of ['+(*)','+(*a)','*(*)','*(a*)','foo/+(*a)','+(@(*))'])
    for (const compile of [p.parse, p.makeRe, p])
      assert.throws(() => compile(glob), /Repeated extglobs are disabled/);
  assert.equal(p('**/*.{ts,js}')('src/main.ts'), true);
  assert.equal(p('file.@(ts|js)')('file.ts'), true);
  assert.equal(p('*.txt')('file.js'), false);
`], { encoding: 'utf8', timeout: 2000 });
assert.equal(probe.status, 0, `Repeated-extglob mitigation failed: ${probe.error ?? probe.stderr}`);
const require = createRequire(import.meta.url);
const compare = require('dir-compare');
const root = mkdtempSync(join(tmpdir(), 'jarvis-glob-'));
try {
  for (const name of ['a','b']) { require('node:fs').mkdirSync(join(root,name)); writeFileSync(join(root,name,'fixture.txt'),'same'); }
  assert.equal(compare.compareSync(join(root,'a'),join(root,'b'),{compareContent:true,includeFilter:'*.txt'}).same,true);
  const legacy = createRequire(resolve('node_modules/dir-compare/package.json'))('minimatch');
  assert.equal(typeof legacy, 'function', 'legacy consumers retain their compatible matcher API');
  const modern = require('minimatch'); assert.equal(modern.minimatch('src/main.ts','**/*.ts'), true);
  console.log('Dependency compatibility passed: legacy directory filters and patched modern globs.');
} finally { rmSync(root,{recursive:true,force:true}); }
