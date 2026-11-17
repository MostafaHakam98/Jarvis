/** Presentation only: the real DOM changes immediately, independently of animation completion. */
const preference = matchMedia('(prefers-reduced-motion: reduce)');
const running = new Set<Animation>();
const departures = new WeakMap<HTMLElement, () => void>();
const rowValues = new WeakMap<HTMLElement, unknown>();

function play(node: HTMLElement, frames: Keyframe[], duration: number, cleanup = () => {}) {
  if (preference.matches) { cleanup(); return; }
  const animation = node.animate(frames, { duration, easing: 'cubic-bezier(.2,.8,.2,1)' });
  running.add(animation);
  animation.onfinish = animation.oncancel = () => { running.delete(animation); cleanup(); };
}
preference.addEventListener('change', () => {
  if (preference.matches) for (const animation of running) animation.cancel();
});

export function enter(node: HTMLElement, surface = false) {
  departures.get(node)?.();
  // Transcript geometry is also used for reading anchors; fade content without moving it.
  play(node, [{ opacity: 0, transform: surface ? 'translateY(5px) scale(.99)' : 'none' }, { opacity: 1, transform: 'none' }], surface ? 200 : 180);
}

/** Animate only presentation after the real pane layout has settled; never resize a live transcript. */
export function movePane(node: HTMLElement, before: DOMRect) {
  const after = node.getBoundingClientRect();
  const x = before.left - after.left, y = before.top - after.top;
  if (Math.abs(x) + Math.abs(y) < 1) return;
  // A full-column or stacked-pane jump would sweep controls across the entire window.
  const shift = (distance: number) => Math.max(-24, Math.min(24, distance));
  play(node, [{ opacity: .8, transform: `translate(${shift(x)}px, ${shift(y)}px)` }, { opacity: 1, transform: 'none' }], 220);
}

/** A short, inert visual copy can fade out without delaying dismissal or retaining keyboard targets. */
export function exit(node: HTMLElement) {
  departures.get(node)?.();
  if (preference.matches || !node.isConnected || node.hidden) return;
  const bounds = node.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const copy = node.cloneNode(true) as HTMLElement;
  copy.classList.add('motionGhost'); copy.inert = true; copy.setAttribute('aria-hidden', 'true');
  for (const part of [copy, ...copy.querySelectorAll('[id]')]) part.removeAttribute('id');
  // Use CSSOM, as both hosts deliberately disallow inline style attributes in the view CSP.
  Object.assign(copy.style, { left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px` });
  document.body.append(copy);
  const remove = () => { copy.remove(); if (departures.get(node) === remove) departures.delete(node); };
  departures.set(node, remove);
  play(copy, [{ opacity: .65, transform: 'none' }, { opacity: 0, transform: 'translateY(3px)' }], 100, remove);
}

export function visible(node: HTMLElement, show: boolean, fadeOut = true) {
  if (node.hidden === !show) return;
  if (!show && fadeOut) exit(node);
  node.hidden = !show;
  if (show) enter(node, true);
}

/** Keep unchanged rows mounted: streaming state updates must not restart entry motion or steal focus. */
export function rows<T extends { id: string }>(parent: HTMLElement, items: readonly T[], render: (item: T) => HTMLElement,
  same: (before: T, after: T) => boolean = (before, after) => JSON.stringify(before) === JSON.stringify(after)) {
  const old = new Map([...parent.children].map(node => [(node as HTMLElement).dataset.key!, node as HTMLElement]));
  const keys = new Set(items.map(item => item.id));
  for (const [key, node] of old) if (!keys.has(key)) { exit(node); node.remove(); }
  for (const [index, item] of items.entries()) {
    let node = old.get(item.id);
    const fresh = !node;
    const previous = node ? rowValues.get(node) as T | undefined : undefined;
    if (!node || !previous || !same(previous, item)) {
      const next = render(item); next.dataset.key = item.id; rowValues.set(next, item);
      node?.replaceWith(next); node = next;
    }
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
    if (fresh) enter(node);
  }
}
