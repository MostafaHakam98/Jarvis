interface ChatChoice { id: string; title: string; busy: boolean; waiting: boolean }
/** A DOM picker avoids platform option surfaces that ignore dark/high-contrast webview colours. */
export function chatPicker(trigger: HTMLButtonElement, list: HTMLElement, activate: (id: string) => void) {
  const choices = new Map<string, HTMLButtonElement>();
  let active = ''; let ordered: ChatChoice[] = []; let search = ''; let searchedAt = 0;
  const close = (focus = false) => { list.hidden = true; trigger.setAttribute('aria-expanded', 'false'); if (focus) trigger.focus(); };
  const focusAt = (index: number) => { const item = ordered[(index + ordered.length) % ordered.length]; if (item) choices.get(item.id)?.focus(); };
  const position = () => {
    const rect = trigger.getBoundingClientRect(); const width = Math.min(Math.max(rect.width, 360), window.innerWidth - 24);
    list.style.width = `${width}px`; list.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`;
    list.style.top = `${rect.bottom + 5}px`; list.style.maxHeight = `${Math.max(48, Math.min(360, window.innerHeight - rect.bottom - 17))}px`;
  };
  const open = () => { position(); list.hidden = false; trigger.setAttribute('aria-expanded', 'true'); focusAt(Math.max(0, ordered.findIndex(item => item.id === active))); };
  window.addEventListener('resize', () => { if (!list.hidden) position(); });
  trigger.addEventListener('click', () => { if (list.hidden) open(); else close(); });
  trigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open(); }
  });
  list.addEventListener('keydown', event => {
    const index = ordered.findIndex(item => choices.get(item.id) === document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      event.preventDefault(); focusAt(event.key === 'Home' ? 0 : event.key === 'End' ? ordered.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      search = Date.now() - searchedAt > 700 ? event.key : search + event.key; searchedAt = Date.now();
      const match = ordered.findIndex(item => item.title.toLocaleLowerCase().startsWith(search.toLocaleLowerCase()));
      if (match >= 0) focusAt(match);
    }
  });
  document.addEventListener('pointerdown', event => { if (!trigger.contains(event.target as Node) && !list.contains(event.target as Node)) close(); });
  document.addEventListener('focusin', event => { if (!trigger.contains(event.target as Node) && !list.contains(event.target as Node)) close(); });
  // Focus can enter a same-origin chat iframe without a pointer event reaching this document.
  window.addEventListener('blur', () => close());
  return {
    update(chats: ChatChoice[], selected: string) {
      ordered = chats; active = selected;
      const focused = (document.activeElement as HTMLElement | null)?.dataset.chatOption;
      const ids = new Set(chats.map(chat => chat.id));
      for (const [id, button] of choices) if (!ids.has(id)) { button.remove(); choices.delete(id); }
      for (const chat of chats) {
        let button = choices.get(chat.id);
        if (!button) {
          button = document.createElement('button'); button.type = 'button'; button.className = 'chatChoice'; button.dataset.chatOption = chat.id; button.setAttribute('role','option');
          const title = document.createElement('span'); title.className = 'chatChoiceTitle'; title.dir = 'auto';
          const status = document.createElement('small'); status.className = 'chatChoiceStatus'; button.append(title,status);
          button.addEventListener('click', () => { activate(chat.id); close(true); }); choices.set(chat.id,button); list.append(button);
        }
        button.firstElementChild!.textContent = chat.title; button.lastElementChild!.textContent = chat.waiting ? 'Waiting for you' : chat.busy ? 'Working' : 'Ready';
        button.dataset.status = chat.waiting ? 'waiting' : chat.busy ? 'working' : 'ready';
        button.setAttribute('aria-selected',String(chat.id === active)); button.tabIndex = chat.id === active ? 0 : -1;
      }
      const chat = chats.find(chat=>chat.id===active);
      const label = chat ? `${chat.waiting ? '● Waiting · ' : chat.busy ? '● Working · ' : ''}${chat.title}` : 'Open chats';
      trigger.querySelector('span')!.textContent = label; trigger.title = label; trigger.dataset.chat = active;
      if (focused && !ids.has(focused) && !list.hidden) focusAt(0);
    },
  };
}
