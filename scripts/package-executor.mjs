import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
const version=JSON.parse(await readFile('package.json','utf8')).version;
await mkdir('apps/executor/release',{recursive:true});
const file='apps/executor/release/jarvis-executor-'+version+'.tar.gz';
execFileSync('tar',['--exclude=*.map','-czf',file,'-C','apps/executor','dist'],{stdio:'inherit'});
console.log('Packaged '+file+' (no user state, token or CLI credentials).');
