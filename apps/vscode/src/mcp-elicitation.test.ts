import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpElicitation } from './mcp-elicitation.js';
import type { Ask } from './agents/types.js';
const signal=new AbortController().signal;
test('MCP forms map explicit answers to typed values without collecting secrets',async()=>{
  const asks:Ask[]=[];
  const result=await mcpElicitation({mode:'form',serverName:'fixture',message:'Choose settings',requestedSchema:{type:'object',required:['name','ok','count','language'],properties:{
    name:{type:'string',minLength:2},ok:{type:'boolean'},count:{type:'integer',minimum:1,maximum:5},
    language:{type:'string',maxLength:2,oneOf:[{const:'fr',title:'French'}]},optional:{type:'string'},
  }}},async ask=>{asks.push(ask);return{kind:'questions',answers:['Cairo','Yes','3','French (fr)','']};},signal);
  assert.equal(result.action,'accept');assert.deepEqual(JSON.parse(JSON.stringify(result.content)),{name:'Cairo',ok:true,count:3,language:'fr'});
  assert.equal(asks.length,1);
});
test('MCP advanced, secret and URL authentication requests are declined without a chat prompt',async()=>{
  let asked=0;
  for(const properties of [{token:{type:'string'}},{password:{type:'string'}},{nested:{type:'object'}},{pattern:{type:'string',pattern:'(a+)+$'}},{empty:{type:'string',enum:[]}},{value:{type:'string',description:'Your API key'}},{count:{type:'number',exclusiveMinimum:5}},{field:{type:'string',oneOf:[{const:'x',pattern:'x'}]}}]){
    const result=await mcpElicitation({mode:'form',requestedSchema:{type:'object',properties}},async()=>{asked++;throw new Error('must not ask');},signal);
    assert.equal(result.action,'decline');
  }
  assert.equal((await mcpElicitation({mode:'url',url:'https://auth.example/secret'},async()=>{asked++;throw new Error('must not ask');},signal)).action,'decline');
  assert.equal(asked,0);
});
test('MCP form validation and cancellation never silently accept missing or out-of-range values',async()=>{
  const params={mode:'form',requestedSchema:{type:'object',required:['count'],properties:{count:{type:'integer',maximum:5}}}};
  assert.equal((await mcpElicitation(params,async()=>({kind:'questions',answers:['8']}),signal)).action,'decline');
  assert.equal((await mcpElicitation(params,async()=>({kind:'questions',answers:['']}),signal)).action,'decline');
  assert.equal((await mcpElicitation(params,async()=>({kind:'permission',decision:'deny'}),signal)).action,'cancel');
});
