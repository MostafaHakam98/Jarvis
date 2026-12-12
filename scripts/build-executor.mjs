import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
const out='apps/executor/dist';
await rm(out,{recursive:true,force:true});await mkdir(out,{recursive:true});
const runtime={name:'executor-runtime',setup(builder){
  builder.onResolve({filter:/^@anthropic-ai\/claude-agent-sdk$/},()=>({path:'./claude-agent-sdk.mjs',external:true}));
  builder.onResolve({filter:/^playwright-core$/},()=>({path:'./browser-engine/index.mjs',external:true}));
}};
await build({entryPoints:['apps/executor/src/main.ts'],outfile:out+'/main.cjs',bundle:true,platform:'node',target:'node22',format:'cjs',sourcemap:true,plugins:[runtime]});
// Jarvis as an ACP agent (stdio) for Yonder, Zed and other ACP clients.
await build({entryPoints:['apps/executor/src/acp-main.ts'],outfile:out+'/acp.cjs',bundle:true,platform:'node',target:'node22',format:'cjs',sourcemap:true,plugins:[runtime]});
await cp('apps/vscode/dist/claude-agent-sdk.mjs',out+'/claude-agent-sdk.mjs');
await cp('apps/vscode/resources',out+'/resources',{recursive:true,filter:path=>!path.endsWith('.svg')});
