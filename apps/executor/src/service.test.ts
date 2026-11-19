import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executorService } from './service.js';
test('executor unit quotes paths without shell evaluation or credential contents',()=>{
  const unit=executorService({node:'/usr/bin/node',entry:'/opt/Jarvis executor/main.cjs',folder:'/work/a%project',data:'/private/data',environmentFile:'/private/telegram.env'});
  assert.match(unit,/entry|main\.cjs/);assert.ok(unit.includes('"/work/a%%project"'));assert.match(unit,/EnvironmentFile=\/private\/telegram.env\n/);
  assert.match(unit,/KillMode=control-group/);assert.doesNotMatch(unit,/JARVIS_TELEGRAM_BOT_TOKEN=/);
  assert.match(unit,/WorkingDirectory=\/work\/a%%project\n/);
  assert.throws(()=>executorService({node:'/usr/bin/node',entry:'/opt/main.cjs',folder:'/tmp/x\nExecStart=bad',data:'/data',environmentFile:'/env'}),/line breaks/);
});
