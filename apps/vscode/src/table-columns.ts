/** Column widths belong to the reply, so streaming re-renders keep the user's layout. */
export function enhanceTables(root: HTMLElement, entryId: string, widths: Record<string, number[]>, persist: () => void) {
  root.querySelectorAll<HTMLTableElement>('table').forEach((table, tableIndex) => {
    const headers = [...table.querySelectorAll<HTMLTableCellElement>('thead th')];
    if (!headers.length) return;
    const key = `${entryId}:${tableIndex}`;
    const group = document.createElement('colgroup');
    const columns = headers.map(() => document.createElement('col'));
    group.append(...columns); table.prepend(group);
    const apply = (values: number[]) => {
      table.classList.add('resizedTable');
      values.forEach((width, index) => { columns[index]!.style.width = `${width}px`; });
      table.style.width = `${values.reduce((sum, width) => sum + width, 0)}px`;
    };
    const restored = widths[key];
    if (restored?.length === headers.length && restored.every(width => Number.isFinite(width) && width >= 64 && width <= 2000)) apply(restored);
    const measure = () => widths[key]?.length === headers.length ? [...widths[key]!] : headers.map(header => Math.max(64, header.getBoundingClientRect().width));
    const save = () => {
      // Bound preferences as conversations grow; transcript content is stored elsewhere.
      while (Object.keys(widths).length > 200) delete widths[Object.keys(widths)[0]!];
      persist();
    };
    headers.forEach((header, index) => {
      const name = header.textContent?.trim() || `Column ${index + 1}`;
      const handle = document.createElement('span'); handle.className = 'columnResize'; handle.tabIndex = 0;
      handle.setAttribute('role', 'separator'); handle.setAttribute('aria-orientation', 'vertical');
      handle.setAttribute('aria-label', `Resize ${name} column`); handle.setAttribute('aria-valuemin', '64'); handle.setAttribute('aria-valuemax', '2000');
      handle.setAttribute('aria-valuenow', String(restored?.[index] ?? 64));
      handle.addEventListener('focus', () => handle.setAttribute('aria-valuenow', String(Math.round(header.getBoundingClientRect().width))));
      handle.title = 'Drag or use arrow keys to resize. Double-click or press Home to reset this table.';
      const set = (values: number[], width: number) => {
        values[index] = Math.round(Math.min(2000, Math.max(64, width)));
        widths[key] = values; apply(values); handle.setAttribute('aria-valuenow', String(values[index]));
      };
      const reset = () => {
        delete widths[key]; table.classList.remove('resizedTable'); table.style.width = '';
        columns.forEach(col => { col.style.width = ''; }); handle.removeAttribute('aria-valuenow'); save();
      };
      handle.addEventListener('dblclick', reset);
      handle.addEventListener('keydown', event => {
        if (event.key === 'Home') { event.preventDefault(); reset(); }
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault(); const values = measure();
          set(values, values[index]! + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 40 : 10)); save();
        }
      });
      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault(); const values = measure(); const start = event.clientX; const width = values[index]!;
        handle.setPointerCapture(event.pointerId);
        const move = (next: PointerEvent) => set(values, width + next.clientX - start);
        const end = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', end); handle.removeEventListener('pointercancel', end); save(); };
        handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
      });
      header.append(handle);
    });
  });
}
