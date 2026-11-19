# Saycraft competitor review — 18 November 2026

> Historical baseline before the five authorized increments. See [implementation and verification status](competitor-implementation-plan.md) for the current 0.10.0 source capabilities and remaining limits.

## Scope and evidence

Compared current official documentation with Saycraft's source on `FT-themes-and-chat-picker-HA`. This is a product capability review, not a hands-on competitor benchmark or a pricing/performance comparison. A missing Jarvis UI does not mean its underlying provider CLI cannot perform the action through its own tools or configuration.

## Confirmed product gaps

| Competitor capability | Saycraft today and the specific gap | Source evidence | Suggested priority |
| --- | --- | --- | --- |
| [Cline checkpoints](https://docs.cline.bot/core-workflows/checkpoints): compare and restore workspace files, task history, or both | Jarvis saves/imports transcripts and session references, but has no workspace snapshot/restore control. Conversation history is not a source-code backup. | `apps/vscode/src/history.ts`, `protocol.ts`, `webview.ts` | High: explicit, reviewable checkpoints before risky edits, with uncommitted-file safeguards. |
| [Cursor Cloud Agents](https://cursor.com/docs/cloud-agent): isolated development VMs that continue without the local computer being connected | Jarvis's Telegram bridge and routines run on the owning desktop/VS Code host. Remote VS Code can run them on a remote machine, but Jarvis does not provision or manage a cloud executor or transfer a live run between hosts. | `apps/desktop/src/main.ts`, `apps/vscode/src/connections/telegram.ts`, `apps/desktop/src/remote/routines.ts`, `apps/vscode/src/workspace.ts` | High strategic value: an optional always-on executor, with explicit credentials, repository access and cost controls. |
| [Cursor Browser](https://cursor.com/docs/agent/tools/browser): integrated browser actions, console/network context and screenshots; [Devin Desktop Previews](https://docs.devin.ai/desktop/previews): select page elements and send errors/components to the agent | Jarvis accepts screenshots/files and displays provider tool output. It has no built-in browser preview pane, DOM selector or console/network context bridge. Provider browser/MCP tools can still operate externally. | `apps/vscode/src/view.ts`, `webview.ts`, `protocol.ts`, `extension.ts` | High for web projects: preview a local dev server and attach selected element/error context. |
| [Cline MCP management](https://docs.cline.bot/mcp/mcp-overview): add local/remote servers, configure credentials, enable/disable/restart and authorize servers | Jarvis already displays provider MCP calls; it lacks a unified server configuration/status/authentication view. Codex MCP elicitation currently declines instead of prompting the user. This is a management/interaction gap, not an absence of MCP execution. | `apps/vscode/src/agents/codex.ts` (`mcpToolCall`, `mcpServer/elicitation/request`), `agents/claude.ts`, `protocol.ts`, `webview.ts` | Medium: show provider-owned server status first; add explicit, provider-compatible authentication flows. |
| [Cursor Tab](https://cursor.com/help/ai-features/tab): predictive inline/multiline edits and navigation to subsequent edits | Jarvis offers chat, selection/file attachments and agent execution. The extension registers no inline-completion provider. | `apps/vscode/src/extension.ts` | Lower: users can already pair Jarvis with another completion extension; avoid duplicating that investment initially. |

The Windsurf previews documentation URL redirected to the Devin Desktop page during this review; the table uses the destination's current title. Claims are limited to the linked pages.

## Existing capabilities that should not be reported as missing

- Claude, Codex and Gemini adapters, model/effort controls, provider skills and reported subagent activity.
- Telegram session connection, incoming text/voice and attachments, approvals, spoken replies, repository selection, `/agent`, `/mode` and scheduled routines.
- Queue editing/steering, multiple chat panes, history/import/export, local dictation, prompt enhancement and permission controls.
- This change adds a readable chat picker, saved collapsible configuration categories and Host/Midnight/Paper/Forest palettes to the shared desktop/extension view.

These are source-confirmed implementation capabilities, not a claim that every provider/platform/live phone path has passed manual acceptance. Relevant implementation areas include `apps/vscode/src/{chat,workspace,webview,history}.ts`, `apps/vscode/src/agents/`, `apps/vscode/src/connections/telegram.ts` and `apps/desktop/src/remote/`.

## Assumptions and recommendations

Assumption: the most valuable workflow remains controlling real development from the phone while retaining local accounts and approval boundaries. Under that assumption, prioritize code checkpoints, then browser context, then an optional always-on executor. The executor is the largest change and needs a separate design for ownership, reconnects, secrets, billing and interrupted-run recovery.

MCP management is useful but should preserve each provider's configuration semantics. Inline completion is optional and can remain a companion-extension feature. None of these recommendations is implemented or committed to the roadmap by this review.

## Outstanding verification

Competitor behavior was researched from official documentation, not exercised with paid accounts. Provider capabilities vary by installed CLI version and account. Existing live phone acceptance, Windows runtime checks and remote CI remain separate gates; this UI/research work does not mark them complete.
