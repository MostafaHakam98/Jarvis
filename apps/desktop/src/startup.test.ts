import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linuxStartup, startupEntry } from './startup.js';

test('startup preserves paths as arguments and safely writes/removes its own autostart entry', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'jarvis-startup-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'autostart', 'jarvis.desktop');
  await linuxStartup(file, true, ['/path with spaces/Jarvis', '--start-hidden', '--jarvis-profile=/profile %name'], '/icon.png');
  const text = await readFile(file, 'utf8');
  assert.match(text, /Exec="\/path with spaces\/Jarvis" "--start-hidden" "--jarvis-profile=\/profile %%name"/);
  assert.throws(() => startupEntry(['a\nb'], '/icon'), /Invalid/);
  await linuxStartup(file, false, [], ''); await assert.rejects(access(file));
});
