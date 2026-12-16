/*
 * Loaded first in each chat pane (a srcdoc frame of the extension page). Extension pages may not run inline scripts,
 * so this replaces the inline bridge the other hosts use: the pane id comes from the frame's data-chat attribute.
 */
interface Panes { acquire(id: string): { activate(): void } }
const id = (window.frameElement as HTMLIFrameElement | null)?.dataset.chat;
const panes = (window.parent as unknown as { jarvisPanes?: Panes }).jarvisPanes;
if (id && panes) {
  (window as unknown as { acquireVsCodeApi(): unknown }).acquireVsCodeApi = () => panes.acquire(id);
  document.addEventListener('pointerdown', () => panes.acquire(id).activate(), true);
  document.addEventListener('focusin', () => panes.acquire(id).activate());
}
