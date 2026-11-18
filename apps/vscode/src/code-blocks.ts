/** Keep code controls outside the horizontal scroller, so Copy stays reachable in narrow panes. */
export function enhanceCodeBlocks(root: HTMLElement, copy: (text: string) => void) {
  root.querySelectorAll('pre').forEach(pre => {
    const code = pre.querySelector('code'); if (!code || pre.parentElement?.classList.contains('codeFrame')) return;
    const frame = document.createElement('div'); frame.className = 'codeFrame';
    const header = document.createElement('div'); header.className = 'codeFrameHeader';
    const language = document.createElement('span'); language.textContent = pre.dataset.lang || 'Text';
    const button = document.createElement('button'); button.className = 'codeCopy'; button.type = 'button';
    button.textContent = 'Copy code'; button.setAttribute('aria-label', 'Copy code block');
    button.addEventListener('click', () => copy(code.textContent ?? ''));
    header.append(language, button); pre.replaceWith(frame); frame.append(header, pre);
    pre.tabIndex = 0; pre.setAttribute('aria-label', `${language.textContent} code block; scroll horizontally for long lines`);
  });
}
