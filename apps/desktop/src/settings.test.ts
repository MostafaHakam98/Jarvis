import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_ONLY_SETTINGS, VSCODE_ONLY_SETTINGS, DesktopSettings } from './settings.js';
import { JsonFile } from './store.js';
import extension from '../../vscode/package.json' with { type: 'json' };

async function settings() {
  const path = join(await mkdtemp(join(tmpdir(), 'jarvis-settings-')), 'settings.json');
  return { path, settings: new DesktopSettings(new JsonFile<Record<string, unknown>>(path, {})) };
}

test('desktop settings use the extension defaults and keep only valid values', async () => {
  const { path, settings: store } = await settings();
  assert.equal(store.get('refinePrompts', 'off'), 'auto', 'schema default wins over the caller fallback');
  assert.equal(store.get('claudePath', ''), 'claude');
  const changed: string[] = [];
  store.onDidChange(affects => { for (const key of ['refinePrompts', 'silenceMs', 'claudeModel']) if (affects(key)) changed.push(key); });
  await store.update('refinePrompts', 'review');
  await store.update('refinePrompts', 'sometimes');
  await store.update('silenceMs', 99_999);
  await store.update('claudeModel', 42);
  await assert.rejects(store.update('unknown', 1), /Unknown setting/);
  assert.equal(store.get('refinePrompts', ''), 'review', 'values outside the enum are ignored');
  assert.equal(store.get('silenceMs', 0), 6000, 'numbers are clamped to the allowed range');
  assert.equal(store.get('claudeModel', ''), '', 'values of the wrong type are ignored');
  assert.deepEqual(changed, ['refinePrompts', 'silenceMs']);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { refinePrompts: 'review', silenceMs: 6000 });
  await store.update('refinePrompts', 'auto');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { silenceMs: 6000 }, 'defaults are not stored');
});

test('the settings sheet lists shared extension settings with desktop wording and omits editor-only controls', async () => {
  const fields = (await settings()).settings.fields();
  assert.deepEqual(fields.map(field => `jarvis.${field.key}`).sort(),
    [...Object.keys(extension.contributes.configuration.properties).filter(key => !VSCODE_ONLY_SETTINGS.includes(key.slice(7))), ...DESKTOP_ONLY_SETTINGS.map(key => `jarvis.${key}`)].sort());
  for (const key of ['claudeEffort', 'codexEffort', 'codexProvider', 'refineProvider']) assert.ok(fields.some(field => field.key === key));
  assert.ok(fields.every(field => !/VS Code/.test(field.description)));
  const model = fields.find(field => field.key === 'localSpeechModel')!;
  assert.deepEqual(model.options?.map(option => option.value), ['tiny', 'base', 'small', 'medium', 'large-v3-turbo']);
  assert.equal(model.value, 'small');
  assert.equal(fields.find(field => field.key === 'silenceMs')?.max, 6000);
});

test('"Keep running when closed" is a desktop-only setting, off by default and first in the sheet', async () => {
  const { path, settings: store } = await settings();
  assert.ok(!Object.hasOwn(extension.contributes.configuration.properties, 'jarvis.runInBackground'), 'VS Code does not show it');
  assert.equal(store.get('runInBackground', true), false, 'off unless turned on');
  const changed: boolean[] = [];
  store.onDidChange(affects => { if (affects('runInBackground')) changed.push(store.get('runInBackground', false)); });
  await store.update('runInBackground', 'yes');
  await store.update('runInBackground', true);
  assert.deepEqual(changed, [true], 'non-boolean values are ignored');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { runInBackground: true });
  const field = store.fields()[0]!;
  assert.deepEqual([field.key, field.title, field.type, field.value], ['runInBackground', 'Keep running when closed', 'boolean', true]);
});

test('notifications default on, Telegram defaults off and phone mode can never be full', async () => {
  const { settings: store } = await settings();
  assert.equal(store.get('notifications', false), true);
  assert.equal(store.get('remoteEnabled', true), false);
  assert.equal(store.get('remoteModeCeiling', ''), 'ask');
  assert.equal(store.get('remoteVoiceConfirm', true), false, 'voice notes are sent once heard unless confirmation is turned on');
  const phone = store.fields().map(field => field.key).filter(key => key.startsWith('remote'));
  assert.deepEqual(phone, ['remoteEnabled', 'remoteModeCeiling', 'remoteNotifyLocal', 'remoteAskReminderMinutes', 'remoteVoiceConfirm', 'remoteVoiceReplies'], 'the phone settings sit together');
  assert.equal(store.get('remoteVoiceReplies', ''), 'voice');
  await store.update('remoteVoiceReplies', 'off');
  await store.update('remoteVoiceReplies', 'invalid');
  assert.equal(store.get('remoteVoiceReplies', ''), 'off');
  for (const key of ['notifications']) {
    assert.ok(!Object.hasOwn(extension.contributes.configuration.properties, `jarvis.${key}`));
  }
  for (const key of ['remoteEnabled', 'remoteModeCeiling', 'remoteNotifyLocal', 'remoteAskReminderMinutes', 'remoteVoiceConfirm', 'remoteVoiceReplies']) assert.ok(Object.hasOwn(extension.contributes.configuration.properties, `jarvis.${key}`), 'phone preferences are shared with VS Code');
  await store.update('remoteModeCeiling', 'auto');
  await store.update('remoteModeCeiling', 'full');
  assert.equal(store.get('remoteModeCeiling', ''), 'auto');
  await store.update('notifications', false);
  assert.equal(store.get('notifications', true), false);
});

test('local Telegram notifications and reminders default off and reminder bounds are enforced', async () => {
  const { settings: store } = await settings();
  assert.equal(store.get('remoteNotifyLocal', true), false);
  assert.equal(store.get('remoteAskReminderMinutes', 5), 0);
  await store.update('remoteNotifyLocal', true); assert.equal(store.get('remoteNotifyLocal', false), true);
  await store.update('remoteAskReminderMinutes', -1); assert.equal(store.get('remoteAskReminderMinutes', 5), 0);
  await store.update('remoteAskReminderMinutes', 2000); assert.equal(store.get('remoteAskReminderMinutes', 0), 1440);
  await store.update('remoteAskReminderMinutes', NaN); assert.equal(store.get('remoteAskReminderMinutes', 0), 1440);
});
