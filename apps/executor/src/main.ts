import { executorService } from './service.js';
import { parseArgs } from 'node:util';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { ExecutorHost } from './host.js';
import { APP_VERSION } from '../../vscode/src/version.js';

async function main() {
  const {values}=parseArgs({options:{folder:{type:'string'},data:{type:'string'},pair:{type:'boolean'},help:{type:'boolean'},version:{type:'boolean'},'print-service':{type:'boolean'},'environment-file':{type:'string'}},strict:true,allowPositionals:false});
  if(values.help){
    console.log('Jarvis executor '+APP_VERSION+'\nUsage: node main.cjs --folder /absolute/repository [--data /private/state] [--pair]\nRequires Node 22+, Git, a signed-in provider CLI, and JARVIS_TELEGRAM_BOT_TOKEN in its private environment.\nNo public listener is opened. --print-service --environment-file /private/telegram.env prints a Linux user-service unit. --pair prints a one-time phone pairing code.\nOptional: JARVIS_SMTP_URL=smtps://user:password@host:465 (and JARVIS_SMTP_FROM) in the same private environment file enables email reports for jobs and missions.');return;
  }
  if(values.version){console.log(APP_VERSION);return;}
  const folder=values.folder;if(!folder)throw new Error('Specify --folder. Use --help for setup.');
  if(values['print-service']){
    if(!values['environment-file'])throw new Error('--print-service requires --environment-file pointing to a private environment file.');
    console.log(executorService({node:process.execPath,entry:join(__dirname,'main.cjs'),folder:resolve(folder),data:resolve(values.data??join(homedir(),'.local/share/jarvis-executor')),environmentFile:resolve(values['environment-file'])}));return;
  }
  const host=new ExecutorHost({folder:resolve(folder),data:resolve(values.data??join(homedir(),'.local/share/jarvis-executor')),resources:join(__dirname,'resources'),status:text=>console.log(text)});
  let stopping=false;
  const stop=()=>{if(stopping)return;stopping=true;void host.stop().catch(error=>{console.error(String(error));process.exitCode=1;});};
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  try{await host.start(values.pair??false);console.log('Executor process started; Telegram connection status is reported above. Provider credentials stay with the installed CLIs.');}
  catch(error){await host.stop();throw error;}
}
void main().catch(error=>{console.error(error instanceof Error?error.message:'Executor startup failed.');process.exitCode=1;});
