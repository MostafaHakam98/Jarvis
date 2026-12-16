// Electron-free helpers the desktop app shares with the Chrome extension host (apps/chrome).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PickItem, PickOptions } from '../../vscode/src/platform.js';
import type { DesktopHostMessage } from '../../vscode/src/protocol.js';

/**
 * The picker a view draws itself, for hosts without native pickers (the desktop app and the Chrome extension).
 * `pick` shows it; `picked` passes on the view's answer (an item index, or null when dismissed).
 */
export function inViewPicker(post: (message: DesktopHostMessage) => void) {
  const picks = new Map<string, (index: number | null) => void>();
  let pickCount = 0;
  return {
    picked(id: string, index: number | null) { picks.get(id)?.(index); },
    async pick<T>(options: PickOptions<T>): Promise<PickItem<T> | undefined> {
      const id = `pick${++pickCount}`;
      let items: PickItem<T>[] = [options.first];
      const show = (placeholder: string, loading: boolean) => post({ type: 'picker', id, title: options.title, placeholder, loading,
        items: items.map(item => ({ label: item.label, ...(item.description ? { description: item.description } : {}) })) });
      let done = false;
      const chosen = new Promise<number | null>(resolve => picks.set(id, resolve));
      show(options.placeholder, true);
      // The user may choose "New conversation" before the list arrives; do not reopen the picker then.
      void options.load().then(loaded => { if (done) return; items = [options.first, ...loaded.items]; show(loaded.placeholder ?? options.placeholder, false); });
      const index = await chosen;
      done = true; picks.delete(id);
      return index === null ? undefined : items[index];
    },
  };
}

/**
 * Speech engines, models and voices are large downloads. When the Jarvis VS Code extension already downloaded them
 * on this computer, the desktop app and the Chrome host use the same folder instead of downloading them again.
 */
export function speechStorage(userData: string, appData: string): string {
  const shared = join(appData, 'Code', 'User', 'globalStorage', 'saycraft-local.saycraft-vscode');
  return existsSync(join(shared, 'speech-env')) || existsSync(join(shared, 'voice-env')) ? shared : join(userData, 'speech');
}
