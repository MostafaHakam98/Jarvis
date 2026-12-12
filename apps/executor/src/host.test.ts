import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ExecutorHost } from './host.js';
import type { Agent, AgentId } from '../../vscode/src/agents/types.js';
import type { Inbound, Outbound } from '../../desktop/src/remote/types.js';
import { TELEGRAM_CAPABILITIES } from '../../desktop/src/remote/telegram.js';

test('headless executor pairs, authorizes, runs tasks/routines, persists routing and shuts down without a GUI or real Telegram', async t => {
  const root=await mkdtemp(join(tmpdir(),'jarvis-executor-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const folder=join(root,'repo'),data=join(root,'data');await mkdir(folder);await mkdir(data);
  await writeFile(join(data,'settings.json'),JSON.stringify({refinePrompts:'off',remoteVoiceReplies:'off'}));
  let deliver!:(event:Inbound)=>Promise<void>|void;let signal!:AbortSignal;const sent:Outbound[]=[];const runs:string[]=[];const statuses:string[]=[];
  const agent=(id:AgentId):Agent=>({
    id,label:id,async check(){},async list(){return[];},async history(){return[];},async complete(){return'';},dispose(){},
    async run(input,hooks){runs.push(input.text);await writeFile(join(folder,'result.txt'),'done');hooks.emit({type:'textDone',id:'result',text:'Executor task verified.'});hooks.emit({type:'done',summary:'1s'});},
  });
  const agents=()=>({claude:agent('claude'),codex:agent('codex'),antigravity:agent('antigravity')});
  const options={folder,data,resources:resolve('apps/vscode/resources'),env:{JARVIS_TELEGRAM_BOT_TOKEN:'123:fixture-only'},ownerDirectory:join(root,'owner'),agents,status:(text:string)=>statuses.push(text),
    adapter:(_token:string,_offset:unknown,health:(online:boolean)=>void)=>({
      channel:'telegram' as const,capabilities:TELEGRAM_CAPABILITIES,send:async(_to:unknown,message:Outbound)=>{sent.push(message);},
      call:async<T>()=>({username:'executor_fixture'}) as T,
      start:(receive:(event:Inbound)=>Promise<void>|void,abort:AbortSignal)=>new Promise<void>(resolve=>{deliver=receive;signal=abort;health(true);abort.addEventListener('abort',()=>resolve(),{once:true});}),
    })};
  const host=new ExecutorHost(options);
  try{
    await host.start(true);await assert.rejects(host.start(),/already started/);
    const sheet=await host.connection.control.sheet();assert.match(sheet.code!,/^\d{6}$/);
    const me={channel:'telegram' as const,userId:'42',chatId:'42'};
    await deliver({kind:'command',name:'start',args:sheet.code!,from:me});
    const before=sent.length;
    await deliver({kind:'text',text:'stranger request',from:{...me,userId:'other',chatId:'other'}});
    assert.equal(sent.length,before);
    await deliver({kind:'text',text:'Create result file',from:me});
    for(let tries=0;!sent.some(message=>message.kind==='text'&&message.text.includes('Executor task verified'))&&tries<250;tries++)await new Promise(resolve=>setTimeout(resolve,20));
    await host.connection.control.bridge.flush();
    assert.equal(await readFile(join(folder,'result.txt'),'utf8'),'done');
    assert.deepEqual(runs,['Create result file']);
    assert.ok(sent.some(message=>message.kind==='text'&&message.text.includes('Executor task verified')));
    await deliver({kind:'command',name:'routine',args:'create hourly 1h repo -- Check repository',from:me});
    await host.connection.control.routines.tick();
    assert.equal(runs.length,2);assert.equal(host.connection.control.routines.list()[0]?.status,'done');
    const persisted=await readFile(join(data,'state.json'),'utf8');
    assert.ok(persisted.includes('remotePairing'));assert.ok(!persisted.includes('123:fixture-only'));
  } finally {await host.stop();}
  assert.equal(signal.aborted,true);
  const restarted=new ExecutorHost(options);
  try{await restarted.start();assert.equal(restarted.connection.control.bridge.pairing?.userId,'42');assert.equal(restarted.connection.control.routines.list().length,1);}
  finally{await restarted.stop();}
  assert.ok(!statuses.some(text=>text.includes('123:fixture-only')));
});

test('headless executor refuses missing credentials without starting a real connection', async t => {
  const data=await mkdtemp(join(tmpdir(),'jarvis-executor-no-token-'));t.after(()=>rm(data,{recursive:true,force:true}));
  const host=new ExecutorHost({folder:data,data:join(data,'state'),resources:data,env:{},ownerDirectory:join(data,'owner')});
  try{await assert.rejects(host.start(),/JARVIS_TELEGRAM_BOT_TOKEN/);}finally{await host.stop();}
});

test('shutdown during executor startup cannot resurrect polling',async t=>{
  const root=await mkdtemp(join(tmpdir(),'jarvis-executor-cancel-'));t.after(()=>rm(root,{recursive:true,force:true}));
  let starts=0;
  const host=new ExecutorHost({folder:root,data:join(root,'data'),resources:resolve('apps/vscode/resources'),env:{JARVIS_TELEGRAM_BOT_TOKEN:'fake-only'},ownerDirectory:join(root,'owner'),
    agents:()=>{const agent=(id:AgentId):Agent=>({id,label:id,async check(){},async list(){return[];},async history(){return[];},async complete(){return'';},async run(){},dispose(){}});return{claude:agent('claude'),codex:agent('codex'),antigravity:agent('antigravity')};},
    adapter:()=>({channel:'telegram',capabilities:TELEGRAM_CAPABILITIES,async send(){},async start(){starts++;}})});
  const starting=host.start();await host.stop();await assert.rejects(starting,/canceled|stopping/);
  assert.equal(starts,0);assert.equal(host.connection.control.running,false);
});
