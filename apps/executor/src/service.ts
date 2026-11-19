import { isAbsolute } from 'node:path';
interface ServicePaths { node: string; entry: string; folder: string; data: string; environmentFile: string }
/** systemd argument quoting, not shell quoting. No secrets are embedded in the unit. */
export function executorService(paths: ServicePaths) {
  const quote=(value:string)=>{
    if(!isAbsolute(value)||/[\x00-\x1f\x7f]/.test(value)||value!==value.trim())throw new Error('Service paths must be absolute and contain no line breaks, control characters or trailing whitespace.');
    return '"'+value.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%').replaceAll('$',()=> '$$')+'"';
  };
  Object.values(paths).forEach(quote);
  return [
    '[Unit]','Description=Jarvis Telegram executor','After=network-online.target','Wants=network-online.target','',
    '[Service]','Type=exec','WorkingDirectory='+paths.folder.replaceAll('%','%%'),'EnvironmentFile='+paths.environmentFile.replaceAll('%','%%'),
    'ExecStart='+[paths.node,paths.entry].map(quote).join(' ')+' --folder '+quote(paths.folder)+' --data '+quote(paths.data),
    'Restart=on-failure','RestartSec=10','TimeoutStopSec=30','KillMode=control-group','UMask=0077',
    'StandardOutput=journal','StandardError=journal','','[Install]','WantedBy=default.target','',
  ].join('\n');
}
