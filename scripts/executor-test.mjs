// Built/archive CLI smoke. No token, provider login, real request, or system service is started.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const version=JSON.parse(await readFile('package.json','utf8')).version;
const root=await mkdtemp(join(tmpdir(),'jarvis-executor-release-'));
const env={...process.env};delete env.JARVIS_TELEGRAM_BOT_TOKEN;
const run=(entry,args)=>spawnSync(process.execPath,[entry,...args],{env,encoding:'utf8',timeout:15000});
try{
  const folder=join(root,'repo');await mkdir(folder);
  const check=entry=>{
    let result=run(entry,['--version']);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),version);
    result=run(entry,['--help']);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/No public listener/);
    result=run(entry,['--folder',folder,'--print-service']); assert.equal(result.status,1); assert.match(result.stderr,/requires --environment-file/);
    result=run(entry,['--folder',folder,'--data',join(root,'data'),'--print-service','--environment-file',join(root,'absent.env')]);
    assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/EnvironmentFile=/);assert.ok(result.stdout.includes('absent.env'));
    result=run(entry,['--folder',folder,'--data',join(root,'data')]);
    assert.equal(result.status,1);assert.match(result.stderr,/Set JARVIS_TELEGRAM_BOT_TOKEN/);
  };
  check(resolve('apps/executor/dist/main.cjs'));
  const archive=resolve('apps/executor/release/jarvis-executor-'+version+'.tar.gz');
  execFileSync('tar',['-xzf',archive,'-C',root]);
  check(join(root,'dist/main.cjs'));
  const names=execFileSync('tar',['-tzf',archive],{encoding:'utf8'});
  assert.doesNotMatch(names,/(?:^|\n).*(?:state\.json|settings\.json|telegram\.env|\.map)(?:\n|$)/);
  console.log('PASS executor built/archive CLI: version, help, safe service generation, missing-token refusal and no packaged profile data');
}finally{await rm(root,{recursive:true,force:true});}
