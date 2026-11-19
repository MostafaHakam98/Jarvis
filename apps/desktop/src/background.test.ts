import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MenuItem } from 'electron';
import { Background, backgroundStatus, closeAction, trayMenu, type BackgroundStatus } from './background.js';

const idle = { busy: false, waiting: false };
const working = { busy: true, waiting: false };
const waiting = { busy: true, waiting: true };

test('the status puts waiting for an answer before working, and counts chats', () => {
  assert.deepEqual(backgroundStatus([]), { activity: 'idle', label: 'Idle' });
  assert.deepEqual(backgroundStatus([idle, idle]), { activity: 'idle', label: 'Idle' });
  assert.deepEqual(backgroundStatus([working, idle]), { activity: 'working', label: 'Working on 1 chat' });
  assert.deepEqual(backgroundStatus([working, working]), { activity: 'working', label: 'Working on 2 chats' });
  assert.deepEqual(backgroundStatus([working, waiting]), { activity: 'waiting', label: 'Waiting for you' });
  assert.deepEqual(backgroundStatus([waiting, waiting]), { activity: 'waiting', label: 'Waiting for you in 2 chats' });
});

function fixture() {
  const calls: string[] = [];
  const shown: BackgroundStatus[] = [];
  let next = 0;
  const background = new Background({ start: () => { calls.push(`start ${++next}`); return next; }, stop: id => calls.push(`stop ${id}`) }, status => shown.push(status));
  return { background, calls, shown };
}

test('the computer stays awake exactly while a chat is busy, with one blocker at a time', () => {
  const { background, calls } = fixture();
  background.update([idle]);
  assert.deepEqual(calls, [], 'idle chats never block sleep');
  background.update([working]);
  background.update([working, working]);
  background.update([waiting]);
  assert.deepEqual(calls, ['start 1'], 'one blocker while any chat is busy, also while it waits for an answer');
  assert.equal(background.keepingAwake, true);
  background.update([idle]);
  assert.deepEqual(calls, ['start 1', 'stop 1']);
  assert.equal(background.keepingAwake, false);
  background.update([working]);
  background.dispose();
  background.dispose();
  assert.deepEqual(calls, ['start 1', 'stop 1', 'start 2', 'stop 2'], 'dispose releases the blocker once');
});

test('the tray is only updated when the status text changes', () => {
  const { background, shown } = fixture();
  background.update([]);
  background.update([idle]);
  background.update([working]);
  background.update([working]);
  background.update([working, idle]);
  background.update([waiting]);
  background.update([idle]);
  assert.deepEqual(shown.map(status => status.label), ['Idle', 'Working on 1 chat', 'Waiting for you', 'Idle']);
});

test('closing hides only when asked to keep running, a tray exists and the app is not quitting', () => {
  assert.equal(closeAction({ quitting: false, keepRunning: true, tray: true }), 'hide');
  assert.equal(closeAction({ quitting: false, keepRunning: false, tray: true }), 'close', 'default: closing quits as before');
  assert.equal(closeAction({ quitting: false, keepRunning: true, tray: false }), 'close', 'never hide without a way back');
  assert.equal(closeAction({ quitting: true, keepRunning: true, tray: true }), 'close', 'a real quit is never blocked');
});

test('the tray menu shows the status first and wires its actions', () => {
  const calls: string[] = [];
  const actions = { open: () => calls.push('open'), keepRunning: (value: boolean) => calls.push(`keep ${value}`), remote: (value: boolean) => calls.push(`remote ${value}`), quit: () => calls.push('quit') };
  const menu = trayMenu({ activity: 'working', label: 'Working on 1 chat' }, true, actions);
  assert.deepEqual(menu.filter(item => item.type !== 'separator').map(item => [item.id, item.label, item.enabled ?? true]), [
    ['status', 'Jarvis: Working on 1 chat', false],
    ['open', 'Open Jarvis', true],
    ['keepRunning', 'Keep running when closed', true],
    ['remote', 'Phone remote: set up in Settings', false],
    ['quit', 'Quit Jarvis', true],
  ]);
  const item = (id: string) => menu.find(entry => entry.id === id)!;
  assert.equal(item('keepRunning').checked, true);
  const click = (id: string, checked = false) => (item(id).click as (menuItem: MenuItem) => void)({ checked } as MenuItem);
  click('open'); click('keepRunning', false); click('quit');
  assert.deepEqual(calls, ['open', 'keep false', 'quit']);
});

test('the tray switches the phone remote once a bot token is set', () => {
  const calls: string[] = [];
  const actions = { open() {}, keepRunning() {}, remote: (value: boolean) => calls.push(`remote ${value}`), quit() {} };
  const remote = (enabled: boolean, available: boolean) => trayMenu({ activity: 'idle', label: 'Idle' }, false, actions, { enabled, available }).find(item => item.id === 'remote')!;
  assert.equal(remote(false, false).enabled, false, 'no token: nothing to switch on');
  const item = remote(false, true);
  assert.deepEqual([item.label, item.type, item.checked], ['Phone remote (Telegram)', 'checkbox', false]);
  (item.click as (menuItem: MenuItem) => void)({ checked: true } as MenuItem);
  assert.equal(remote(true, false).checked, true, 'a running remote can always be switched off');
  assert.deepEqual(calls, ['remote true']);
});

test('Away keeps the desktop awake between routine runs and releases only its own demand', () => {
  const { background, calls } = fixture();
  background.update([idle]); background.setAway(true); background.setAway(true);
  assert.deepEqual(calls, ['start 1']);
  background.update([working]); background.update([idle]); assert.equal(background.keepingAwake, true);
  background.setAway(false); assert.deepEqual(calls, ['start 1', 'stop 1']);
  background.update([working]); background.setAway(true); background.setAway(false);
  assert.equal(background.keepingAwake, true, 'a running chat retains the blocker after Away ends');
  background.update([idle]); assert.deepEqual(calls, ['start 1', 'stop 1', 'start 2', 'stop 2']);
  background.setAway(true); background.dispose(); background.update([working]); background.setAway(true); assert.equal(background.keepingAwake, false);
});

test('failed Away sleep acquisition does not leave a hidden keep-awake demand', () => {
  const background = new Background({ start: () => { throw new Error('OS refused inhibitor'); }, stop() {} }, () => {});
  assert.throws(() => background.setAway(true), /refused/);
  assert.doesNotThrow(() => background.update([idle]));
  assert.equal(background.keepingAwake, false); background.dispose();
});
