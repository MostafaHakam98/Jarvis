import { renderWorkspace } from '../../vscode/src/view.js';

/**
 * The extension page, rendered at build time. Extension pages run under Chrome's own policy (scripts from the
 * extension only), so the fixed nonce only satisfies the view's own CSP meta tag; it grants nothing further.
 */
export function panelHtml(): string {
  return renderWorkspace({ nonce: 'jarvischrome', cspSource: "'self'", script: '/webview.js', style: '/style.css', theme: '/theme.css', app: 'desktop',
    bridge: { workspace: '/page.js', pane: '/pane.js' } });
}
