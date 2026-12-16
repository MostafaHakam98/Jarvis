import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { PickItem, PickOptions } from '../../vscode/src/platform.js';

type Step = { kind: 'use' } | { kind: 'go'; path: string };
/** Enough to find a folder by typing in the picker's filter, without listing a huge directory. */
const MAX_FOLDERS = 1000;

/** Visible subfolders, sorted. A folder that cannot be read lists nothing. */
export async function subfolders(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b)).slice(0, MAX_FOLDERS);
  } catch { return []; }
}

/**
 * A page in Chrome cannot show the system folder dialog for the host, so folders are chosen one level at a time with
 * the view's picker: open the folder shown, go up, go home, or go into a subfolder. Undefined when dismissed.
 */
export async function browseFolder(pick: <T>(options: PickOptions<T>) => Promise<PickItem<T> | undefined>,
  options: { title: string; start: string; home: string; action?: string }): Promise<string | undefined> {
  let current = options.start;
  // Bounded, so a view that keeps answering cannot keep the host in this loop forever.
  for (let step = 0; step < 500; step++) {
    const here = current;
    const parent = dirname(here);
    const chosen = await pick<Step>({
      title: options.title, placeholder: `${here}: type to filter subfolders`,
      first: { label: `${options.action ?? 'Open'} ${basename(here) || here}`, description: here, value: { kind: 'use' } },
      load: async () => ({ items: [
        ...(parent !== here ? [{ label: '.. (parent folder)', description: parent, value: { kind: 'go', path: parent } as Step }] : []),
        ...(here !== options.home ? [{ label: '~ (home folder)', description: options.home, value: { kind: 'go', path: options.home } as Step }] : []),
        ...(await subfolders(here)).map(name => ({ label: `${name}/`, value: { kind: 'go', path: join(here, name) } as Step })),
      ] }),
    });
    if (!chosen) return undefined;
    if (chosen.value.kind === 'use') return here;
    current = chosen.value.path;
  }
  return undefined;
}
