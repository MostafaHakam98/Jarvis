import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonFile } from './store.js';
const fallback = () => ({ global: {}, folders: {} });
test('missing state uses independent defaults and valid state still saves atomically', async () => {
  const root = mkdtempSync(join(tmpdir(),'jarvis-store-')); const path = join(root,'state.json');
  const defaults = fallback(); const file = new JsonFile(path, defaults); Object.assign(file.data.global,{ saved: true });
  assert.deepEqual(defaults, fallback()); await file.save();
  assert.equal(new JsonFile(path, fallback()).data.global && JSON.parse(readFileSync(path,'utf8')).global.saved, true);
  assert.equal(file.recovery, undefined); assert.deepEqual(readdirSync(root),['state.json']);
});
for(const raw of ['{ damaged', '[]', 'null', '{"global":[],"folders":{}}']) test(`damaged state is preserved privately before defaults can be saved: ${raw}`, async () => {
  const root=mkdtempSync(join(tmpdir(),'jarvis-store-'));const path=join(root,'state.json');writeFileSync(path,raw);
  const warnings:string[]=[];const file=new JsonFile(path,fallback(),text=>warnings.push(text));
  const backup=readdirSync(root).find(name=>name.endsWith('.bak'))!;
  assert.ok(backup);assert.equal(readFileSync(join(root,backup),'utf8'),raw);assert.equal(statSync(join(root,backup)).mode&0o777,0o600);
  assert.equal(warnings.length,1);assert.match(warnings[0]!,/original was preserved/);await file.save();assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),fallback());
  assert.equal(readFileSync(join(root,backup),'utf8'),raw);
});
test('read failures are reported instead of replacing existing state',()=>{
  const path=join(mkdtempSync(join(tmpdir(),'jarvis-store-')),'state.json');mkdirSync(path);
  assert.throws(()=>new JsonFile(path,fallback()),/original file was left unchanged/);assert.ok(statSync(path).isDirectory());
});
