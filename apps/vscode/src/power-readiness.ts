import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir } from 'node:fs/promises';
import type { AwayCheck } from './away.js';
const exec = promisify(execFile);
export interface PowerProbe {
  platform: string; remote: boolean; desktop: boolean; inhibited: boolean; onBattery?: boolean;
  read(path: string): Promise<string>; list(path: string): Promise<string[]>; setting(key: string): Promise<string>;
}
export const nativePowerProbe = (options: Pick<PowerProbe, 'remote' | 'desktop' | 'inhibited'> & { onBattery?: boolean }): PowerProbe => ({
  ...options, platform: process.platform, read: path => readFile(path, 'utf8'), list: path => readdir(path),
  setting: async key => (await exec('gsettings', ['get', 'org.gnome.settings-daemon.plugins.power', key], { timeout: 2000, maxBuffer: 4096, windowsHide: true })).stdout.trim(),
});
/** Read-only probes. Unknown host settings never become a passing check. */
export async function powerReadiness(probe: PowerProbe): Promise<AwayCheck[]> {
  let battery = probe.onBattery;
  if (battery === undefined && probe.platform === 'linux') {
    try {
      const supplies = await probe.list('/sys/class/power_supply');
      const states = await Promise.all(supplies.map(async name => {
        const base = '/sys/class/power_supply/' + name + '/';
        try {
          const type = (await probe.read(base + 'type')).trim();
          if (['Mains', 'USB', 'USB_C'].includes(type)) return (await probe.read(base + 'online')).trim() === '1' ? 'ac' : 'offline';
          if (type === 'Battery') return (await probe.read(base + 'status')).trim() === 'Discharging' ? 'battery' : 'battery-present';
        } catch { /* missing hardware property */ }
        return 'unknown';
      }));
      if (states.includes('ac')) battery = false;
      else if (states.includes('battery')) battery = true;
    } catch { /* sysfs is unavailable */ }
  }
  const checks: AwayCheck[] = [{
    id: 'power', label: probe.remote ? 'Host power' : 'Laptop power',
    level: battery === false ? 'ok' : 'warning',
    detail: battery === true ? 'On battery. Plug in before leaving; battery exhaustion still stops work.'
      : battery === false ? 'External power reported. Keep the host powered and online.' : 'Power source could not be verified. Confirm the host will stay powered.',
  }];
  let automatic: string | undefined;
  if (probe.platform === 'linux') {
    try {
      const kind = battery === true ? 'battery' : 'ac';
      const [type, timeout] = await Promise.all([probe.setting('sleep-inactive-' + kind + '-type'), probe.setting('sleep-inactive-' + kind + '-timeout')]);
      if (type === "'nothing'" || /^\d+$/.test(timeout) && Number(timeout) === 0) automatic = 'disabled';
      else if (["'suspend'", "'hibernate'", "'shutdown'"].includes(type) && /^\d+$/.test(timeout) && Number(timeout) > 0) automatic = 'enabled';
    } catch { /* other desktops/platforms stay unknown */ }
  }
  checks.push({
    id: 'sleep', label: 'Automatic sleep',
    level: probe.inhibited || automatic === 'disabled' ? 'ok' : 'warning',
    detail: probe.inhibited ? 'Jarvis holds a sleep inhibitor. Lid closure, manual suspend and shutdown can still interrupt work.'
      : automatic === 'disabled' ? 'GNOME automatic sleep is disabled for ' + (battery === true ? 'battery power.' : 'AC power.') + ' Lid closure and manual suspend can still interrupt work.'
      : probe.desktop ? 'Starting desktop Away mode requests a sleep inhibitor between jobs. OS sleep settings are ' + (automatic ?? 'unknown') + '; keep the lid open.'
      : 'Automatic sleep is ' + (automatic ?? 'unknown') + '. This host cannot enforce sleep prevention; disable automatic suspend locally and keep the lid open.',
  });
  return checks;
}
