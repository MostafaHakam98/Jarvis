# Jarvis 1.0.0 release verification

## Scope

Consolidates the previously merged Autopilot J1/J2 work with multi-account switching, shared usage-limit routing, Antigravity ACP, Autopilot context in chats, Connections transport improvements, and the Yonder ACP bridge. The desktop workspace adds a navigation rail at 1200 pixels, revised typography and slate surfaces, clearer account controls, conversation spacing and a new composer treatment. VS Code and narrower desktop windows retain the compact toolbar.

The integration preserves legacy extension/application identifiers and the newer repository store migration. Old Gemini archives and saved ACP threads map to Antigravity without resuming an incompatible Gemini session. Extra account homes retain their own credentials and share supported configuration; Codex conversations use a handoff when switching accounts.

## Observed checks on 12 December 2026

- Typecheck and build pass. The full suite passed 684 tests; the additional ACP migration regression passes in the six-test ACP suite.
- All four workspace UI cases pass, including split chats, drafts, scrolling, Connections and a 1440-pixel navigation rail. Autopilot and Catch-up browser suites pass.
- Native desktop and VS Code UI smoke checks pass in isolated profiles, including settings, Connections routing, multi-chat and Autopilot context chats.
- A real JarvisPanel request through `agy acp` returns the expected marker with Autopilot context. Real Codex checks pass for queued follow-ups, approval, editing a disposable file, resume, history, skills and plan mode.
- Runtime dependency audit is clean. The existing reviewed build-tool glob advisory exception remains, expiring 5 January 2027. Source guard and dependency compatibility checks pass.
- Linux AppImage and deb packages build. Executor packaging and its isolated smoke check pass. Final packages must be regenerated after the final source build.

Local logs use `.tmp/release-*.log`; browser images are in `.tmp/ui/`, native images in `.tmp/desktop/`. These are generated evidence, not versioned source. The release manifest records revision and SHA-256 hashes after packaging.

## Publication and installation

Hosted checks, final package hashes and installed payload verification are recorded when the final revision is published. Source completion alone does not establish installation.

## Remaining platform boundaries

Actual Windows provider sign-in, hardware microphone quality, phone-browser voice and external always-on executor acceptance require their corresponding devices/accounts. Automated Windows packaging and installed-app smoke checks run on GitHub Actions. No external executor host is provisioned by this release. Existing local accounts, bots and profiles remain in their private stores.
