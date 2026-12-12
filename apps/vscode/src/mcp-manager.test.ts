import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpArguments, mcpServers, mcpWebUrl, McpManager, type McpAuthState } from './mcp-manager.js';

test('MCP commands use verified provider arguments and never a shell; destructive/configuration actions require explicit confirmation',()=>{
  assert.deepEqual(mcpArguments({agent:'codex',action:'add',name:'docs',transport:'http',target:'https://example.com/mcp',confirmed:true}),['mcp','add','docs','--url','https://example.com/mcp']);
  assert.deepEqual(mcpArguments({agent:'claude',action:'add',name:'docs',transport:'stdio',target:'npx',args:['-y','tool;echo nope'],confirmed:true}),['mcp','add','--scope','user','docs','--','npx','-y','tool;echo nope']);
  // agy mcp 1.5.25: no scopes, flags before <name>, -- before a stdio command.
  assert.deepEqual(mcpArguments({agent:'antigravity',action:'remove',name:'docs',confirmed:true}),['mcp','remove','docs']);
  assert.deepEqual(mcpArguments({agent:'antigravity',action:'add',name:'docs',transport:'http',target:'https://example.com/mcp',confirmed:true}),['mcp','add','--type','http','docs','https://example.com/mcp']);
  assert.deepEqual(mcpArguments({agent:'antigravity',action:'add',name:'fs',transport:'stdio',target:'npx',args:['-y','server'],confirmed:true}),['mcp','add','fs','--','npx','-y','server']);
  assert.deepEqual(mcpArguments({agent:'antigravity',action:'enable',name:'docs'}),['mcp','enable','docs']);
  assert.throws(()=>mcpArguments({agent:'antigravity',action:'login',name:'docs'}),/no MCP sign-in/);
  assert.throws(()=>mcpArguments({agent:'codex',action:'remove',name:'docs'}),/Confirm/);
  assert.throws(()=>mcpArguments({agent:'claude',action:'login',name:'--config'}),/server name/);
  assert.throws(()=>mcpArguments({agent:'codex',action:'disable',name:'docs'}),/native provider/);
  for(const url of ['javascript:alert(1)','file:///secret','http://example.com/mcp','https://name:secret@example.com'])
    assert.throws(()=>mcpWebUrl(url));
});
test('MCP inventory strips URLs, environment values and headers instead of forwarding configuration',()=>{
  const output=JSON.stringify([{name:'docs',enabled:true,transport:{url:'https://example.com?token=secret',env:{TOKEN:'secret'}}},{name:'disabled',enabled:false}]);
  assert.deepEqual(mcpServers('codex',output),[{name:'docs',state:'configured'},{name:'disabled',state:'disabled'}]);
  assert.deepEqual(mcpServers('claude','Checking MCP server health...\ndocs: npx tool - ✓ Connected\nprivate: https://x?token=secret - Failed to connect'),[{name:'docs',state:'connected'},{name:'private',state:'unavailable'}]);
  assert.ok(!JSON.stringify(mcpServers('codex',output)).includes('secret'));
  assert.throws(()=>mcpServers('antigravity','Unrecognized status output'),/Unsupported/);
});
test('native MCP authentication accepts callbacks only for the matching pending flow and cancellation waits for the process',async t=>{
  const root=await mkdtemp(join(tmpdir(),'jarvis-mcp-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const script=join(root,'cli.cjs');
  await writeFile(script,"if(process.argv.includes('list')){console.log(JSON.stringify([{name:'docs',enabled:true,env:{TOKEN:'private-secret'}}]));}else if(process.argv.includes('login')){console.log('Authorize https://example.com/authorize?state=fixture');process.stdin.once('data',()=>process.exit(0));}else if(process.argv.includes('fail')){console.error('private-secret');process.exit(1);}");
  const states:McpAuthState[]=[];const manager=new McpManager(()=>'',root,state=>states.push(state),async()=>({file:process.execPath,args:[script]}));
  try{
    assert.deepEqual(await manager.list('codex'),[{name:'docs',state:'configured'}]);
    const pending=manager.change({agent:'codex',action:'login',name:'docs'});
    for(let tries=0;!states.some(state=>state.url)&&tries<100;tries++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(states.some(state=>state.url==='https://example.com/authorize?state=fixture'));
    assert.throws(()=>manager.callback('claude','http://localhost/callback?code=test'),/matching/);
    assert.throws(()=>manager.callback('codex','javascript:alert(1)'));
    manager.callback('codex','http://localhost/callback?code=test');await pending;assert.equal(states.at(-1)?.busy,false);
    const canceled=manager.change({agent:'codex',action:'login',name:'docs'});
    for(let tries=0;states.at(-1)?.busy!==true&&tries<100;tries++)await new Promise(resolve=>setTimeout(resolve,10));
    manager.cancel();await assert.rejects(canceled,/canceled/);
    await assert.rejects(manager.change({agent:'codex',action:'remove',name:'fail',confirmed:true}),error=>!String(error).includes('private-secret'));
  }finally{manager.dispose();}
});

test('an MCP authentication input error retains the operation guard until its CLI exits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-mcp-input-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, 'cli.cjs');
  const marker = join(root, 'terminating'); const release = join(root, 'release');
  await writeFile(script, "const fs=require('node:fs');fs.closeSync(0);process.on('SIGTERM',()=>fs.writeFileSync(process.argv[2],'waiting'));console.log('Authorize https://example.com/auth');setInterval(()=>{if(fs.existsSync(process.argv[3]))process.exit(0);},10);setTimeout(()=>process.exit(0),10000);");
  const states: McpAuthState[] = [];
  const manager = new McpManager(() => '', root, state => states.push(state), async () => ({ file: process.execPath, args: [script, marker, release] }));
  try {
    const operation = manager.change({ agent: 'codex', action: 'login', name: 'docs' });
    const rejected = assert.rejects(operation, /authentication input closed/);
    for (let tries = 0; !states.some(state => state.url) && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(states.some(state => state.url));
    manager.callback('codex', 'http://localhost/callback?code=fixture');
    // Windows terminates a child immediately on kill; POSIX permits a delayed graceful exit.
    if (process.platform !== 'win32') {
      for (let tries = 0; tries < 100; tries++) {
        if (await readFile(marker, 'utf8').catch(() => '') === 'waiting') break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(await readFile(marker, 'utf8'), 'waiting');
      await assert.rejects(manager.change({ agent: 'codex', action: 'remove', name: 'docs', confirmed: true }), /current MCP operation/);
    }
    await writeFile(release, 'exit');
    await rejected;
    assert.equal(states.at(-1)?.busy, false);
  } finally { manager.dispose(); }
});
