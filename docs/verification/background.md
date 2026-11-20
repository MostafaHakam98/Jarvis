# Background, login and power acceptance

Use an isolated development profile and disposable repository; leave normal Jarvis instances untouched. Run commands from the repository root:

```bash
npm run build
node scripts/desktop-test.mjs ui
node scripts/vscode-test.mjs ui
npm run desktop -- --profile .tmp/jarvis-background-test /path/to/disposable/repository
```

For a machine where Chromium's sandbox cannot start in development, the launcher supports `--no-sandbox`; see the [desktop development guide](../../apps/desktop/README.md#sandbox-on-ubuntu-development). This is an environment workaround, not a production security setting.

## Device checks

1. With Remote and Keep running when closed off, closing the window quits. Relaunch the same test profile.
2. Enable Keep running when closed; close to tray, reopen and quit explicitly. Verify saved settings and no duplicate host/agent processes. Tray availability depends on the desktop environment.
3. Run harmless work, hide/unfocus the window and verify working/waiting/done tray states. System completion, failure and approval notifications should open the correct chat; Do Not Disturb/OS notification permissions affect visibility.
4. Check that active work requests the sleep blocker and releases its demand when idle/stopped. Enable Away and check the blocker remains between routine runs and releases on Away off/disconnect. Inspect OS state; do not infer physical sleep prevention solely from a unit test.
5. Verify Remote on keeps the app reachable through the tray using a paired phone on mobile data. Use a separate test bot; do not displace a busy normal poller.
6. Test a disposable user's login-startup behavior. Distinguish closing a window, quitting the process, logging out and powering down. Startup does not wake a sleeping machine.
7. Test lid close, manual suspend, automatic sleep, wake and a temporary network outage. Record what actually ran, what waited and which updates arrived after reconnect.
8. For idle desktop/VS Code bot handoff, verify pairing/offset continuity and no duplicate pollers. Active/queued work, pending approvals, media or routines must block transfer.
9. Test [queue recovery](recovery.md) separately from tray hiding. Hiding is not a process restart. On the server, verify the service lifetime and job/report behavior across logout/restart.

Native Windows, real sleep/lid behavior and a previous Linux Wayland compositor failure remain independent acceptance gates. Do not change the user's global power settings during automated checks. Record device evidence in the [verification register](README.md).
