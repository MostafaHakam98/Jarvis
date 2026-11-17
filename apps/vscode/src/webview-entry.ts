import { startWorkspace } from './workspace-view.js';

if (document.body.dataset.surface === 'workspace') void startWorkspace().catch(error => {
  const notice = document.getElementById('workspaceNotice')!;
  notice.hidden = false; notice.textContent = `Could not open chats. Reload Jarvis. ${error instanceof Error ? error.message : ''}`;
});
else void import('./webview.js');
