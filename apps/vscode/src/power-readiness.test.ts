import { test } from 'node:test';
import assert from 'node:assert/strict';
import { powerReadiness, type PowerProbe } from './power-readiness.js';
const fixture = (overrides: Partial<PowerProbe> = {}): PowerProbe => ({ platform: 'linux', desktop: false, remote: false, inhibited: false,
  read: async path => path.endsWith('type') ? 'Mains' : '1', list: async () => ['AC'],
  setting: async key => key.endsWith('type') ? "'suspend'" : '600', ...overrides });
test('power checks distinguish external power, sleep risks and an active inhibitor without changing OS settings', async () => {
  const risky = await powerReadiness(fixture());
  assert.equal(risky[0]?.level, 'ok'); assert.equal(risky[1]?.level, 'warning'); assert.match(risky[1]!.detail, /cannot enforce/);
  const protectedHost = await powerReadiness(fixture({ desktop: true, inhibited: true }));
  assert.equal(protectedHost[1]?.level, 'ok'); assert.match(protectedHost[1]!.detail, /manual suspend/);
  const disabled = await powerReadiness(fixture({ setting: async key => key.endsWith('type') ? "'nothing'" : '3600' }));
  assert.equal(disabled[1]?.level, 'ok');
});
test('battery, unsupported settings and remote host uncertainty remain visible warnings', async () => {
  const battery = await powerReadiness(fixture({ read: async path => path.endsWith('type') ? 'Battery' : 'Discharging' }));
  assert.equal(battery[0]?.level, 'warning'); assert.match(battery[0]!.detail, /On battery/);
  const unknown = await powerReadiness(fixture({ platform: 'win32', remote: true }));
  assert.ok(unknown.every(check => check.level === 'warning'));
  assert.equal(unknown[0]?.label, 'Host power');
  const broken = await powerReadiness(fixture({ list: async () => { throw new Error('missing'); }, setting: async () => { throw new Error('unsupported'); } }));
  assert.ok(broken.every(check => check.level === 'warning'));
});
