import type { Answer, Ask } from './agents/types.js';
type Json=Record<string,any>;
const decline=()=>({action:'decline' as const,content:null,_meta:null});
/** Native flat MCP forms only. Secrets, URL auth and advanced schemas stay in native authentication. */
export async function mcpElicitation(params:Json,ask:(ask:Ask,signal:AbortSignal)=>Promise<Answer>,signal:AbortSignal){
  if(signal.aborted)return {action:'cancel' as const,content:null,_meta:null};
  if(params.mode!=='form'||/password|secret|token|api.?key|authorization/i.test(String(params.message??'')))return decline();
  const schema=params.requestedSchema;
  if(!schema||schema.type!=='object'||!schema.properties||typeof schema.properties!=='object'||Array.isArray(schema.properties))return decline();
  if(Object.keys(schema).some(key=>!['type','properties','required','title','description','$schema','additionalProperties'].includes(key)))return decline();
  const fields=Object.entries(schema.properties) as [string,Json][];
  if(!fields.length||fields.length>10)return decline();
  const required=Array.isArray(schema.required)?schema.required:[];if(required.some((key:unknown)=>!fields.some(([name])=>name===key)))return decline();
  const labels:Map<string,unknown>[]=[];
  for(const [name,field]of fields){
    if(!field||typeof field!=='object'||Array.isArray(field)||Object.keys(field).some(key=>!['type','title','description','format','enum','enumNames','oneOf','minLength','maxLength','minimum','maximum'].includes(key))||/password|secret|token|api.?key|authorization/i.test(name+' '+String(field.title??'')+' '+String(field.description??''))||field.format==='password'||field.pattern||!['string','number','integer','boolean'].includes(field.type))return decline();
    if(field.format&&!['email','uri','date','date-time'].includes(field.format))return decline();
    if(['minLength','maxLength'].some(key=>field[key]!==undefined&&(!Number.isInteger(field[key])||field[key]<0))||field.minLength>4000)return decline();
    if(['minimum','maximum'].some(key=>field[key]!==undefined&&!Number.isFinite(field[key])))return decline();
    if(field.oneOf!==undefined&&(!Array.isArray(field.oneOf)||field.oneOf.some((item:Json)=>!item||typeof item!=='object'||Object.keys(item).some(key=>!['const','title'].includes(key)))))return decline();
    const choices:unknown[]=field.enum??(Array.isArray(field.oneOf)?field.oneOf.map((item:Json)=>item.const):[]);
    if((field.enum!==undefined&&!choices.length)||!Array.isArray(choices)||choices.length>50||choices.some(item=>typeof item!=='string'||item.length>200))return decline();
    const map=new Map<string,unknown>();
    for(const [index,value]of choices.entries()){
      const title=field.oneOf?.[index]?.title??field.enumNames?.[index];
      const label=typeof title==='string'&&title!==value?title.slice(0,200)+' ('+value+')':String(value);
      map.set(label,value);
    }
    if(field.type==='boolean'){map.set('Yes',true);map.set('No',false);}
    labels.push(map);
  }
  const answer=await ask({kind:'questions',questions:fields.map(([name,field],index)=>({
    question:'MCP '+String(params.serverName??'server').slice(0,80)+' requests information. Your submitted answers will be sent to that server.\n'+String(params.message??'').slice(0,2000)+'\n'+String(field.title??name).slice(0,200)+(required.includes(name)?' (required)':' (optional)')+'\n'+String(field.description??'').slice(0,1000),
    options:[...labels[index]!.keys()].map(label=>({label})),multiSelect:false,
  }))},signal);
  if(signal.aborted||answer.kind!=='questions')return {action:'cancel' as const,content:null,_meta:null};
  const content:Record<string,unknown>=Object.create(null);
  for(const [index,[name,field]]of fields.entries()){
    const text=answer.answers[index]??'';
    if(!text){if(required.includes(name))return decline();continue;}
    let value:unknown=labels[index]!.has(text)?labels[index]!.get(text):text;
    if(labels[index]!.size&&!labels[index]!.has(text))return decline();
    if(field.type==='number'||field.type==='integer'){
      value=Number(text);
      if(!Number.isFinite(value)||(field.type==='integer'&&!Number.isInteger(value))||(field.minimum!==undefined&&Number(value)<field.minimum)||(field.maximum!==undefined&&Number(value)>field.maximum))return decline();
    }
    if(field.type==='string'){
      const input=String(value);
      if(input.length>Math.min(field.maxLength??4000,4000)||input.length<(field.minLength??0))return decline();
      if(field.format==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input))return decline();
      if(field.format==='uri'){try{new URL(input);}catch{return decline();}}
      if(field.format==='date'&&(!/^\d{4}-\d{2}-\d{2}$/.test(input)||!Number.isFinite(Date.parse(input))||new Date(input).toISOString().slice(0,10)!==input))return decline();
      if(field.format==='date-time'&&(!input.includes('T')||!Number.isFinite(Date.parse(input))))return decline();
    }
    content[name]=value;
  }
  return {action:'accept' as const,content,_meta:null};
}
