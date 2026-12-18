# Continuity server strategy: one session that outlives every device

Written 17 December 2026. Read the [Jarvis and Yonder comparison](jarvis-yonder-comparison.md) first; this document builds on its verdict: Yonder is the runtime, Jarvis is the orchestration, and they connect over ACP. It extends the [vision](vision.md) and the [ordered roadmap](roadmap.md), items 3 and 5 and the WhatsApp condition. It does not replace them, and nothing in it is a commitment or a claim that a server exists.

## The idea, as stated

A permanent server, for example on Cloudflare, holds session context but not the data or the code. Then:

1. Open the app on this laptop and resume where you left off.
2. The work continues after the laptop closes.
3. Check on it from the phone, through WhatsApp (replacing Telegram, using third-party software) or through a Jarvis/Yonder phone app.
4. Resume from another laptop that has Yonder or Jarvis installed.

"Generic and specialized ecosystem" is read here as Jarvis being the generic operating layer for work and life, and Yonder (and specialist agents) as the specialized runtime for code on your machines. Correct this if you meant something else.

### User direction update, 17 December 2026

- **POC location:** "We may have a POC on the daos." The strongest match is the existing SSH alias `daos`, which you accepted on 17 December 2026. It is unreachable without the office network or VPN, so it is now a deferred option rather than the assumed POC host (see the update below). The POC host choice is open; the runner-selection section lists candidates reachable today.
- **No VPN dependency (update, 17 December 2026):** the VPN will not be working for the foreseeable future. The POC and the near-term phases must not depend on it or on office-network access. "VPN" here means the office/corporate path that would reach `10.100.70.13`; the existing Tailscale tailnet is a separate, working path and is not covered by this constraint. If you meant Tailscale too, the options below that rely on it (`aramco-1`, phone reachability in option A) need revisiting. This does not replace the conditional `aramco-1` recommendation or authorize either deployment.
- **Target hosting direction:** a free Cloudflare tier "or something" similar after the POC. This is a desired direction, not a selected provider/product or a verified zero-cost deployment. Specific Cloudflare services, current capabilities and free-tier limits need verification before selection. The context-only cloud constraint still leaves code, data and execution on authorized, available runners; a free control plane does not establish free execution.
- **Multi-user connectivity:** each person can choose and attach the machines or runners they are authorized to use. The design must support that choice without giving them access to another person's machines, credentials, sessions or decisions merely because they use the same application.

## Does this move us toward the goal?

**Yes. It is the missing half of the vision, with one correction to the constraint.**

### The main goal

The [vision](vision.md) already says it: *state an outcome once, let it run with explicit authority and budget, and receive evidence or decisions on whatever device is at hand.* It also says "Execution takes place on a selected always-on server when the laptop is off. Approvals, budgets, ownership and cancellations follow the work."

In one sentence: **one persistent, owner-controlled unit of work that outlives any single device.** Jarvis today has the "outcome, authority, evidence" part. Neither product yet has the "outlives any device" part end to end. Yonder's hub comes closest, on one tailnet.

Success is measurable, which keeps the ambition honest:

- Share of started tasks that finish with the laptop closed.
- Time from opening a second device to seeing the live session (target: seconds, no export).
- Decisions that waited longer than an hour because no device was reachable.
- Tasks lost or duplicated across a device switch (target: zero).

### The correction: context alone cannot continue the work

Work that edits code has to run where the code is, with the provider CLI signed in there. A server that holds only context can remember and coordinate the work, but it cannot do it. So requirement 2 ("continues when the laptop closes") needs a second component the idea does not name: **an always-on runner that has the code**. That can be a home machine, a build box you already SSH into, or a VPS. A closed laptop cannot be that runner: Jarvis's Away mode explicitly does not survive lid closure or suspend.

The constraint is still right, applied to the right component. Split the system into three planes:

| Plane | Holds | Runs on | Already exists as |
| --- | --- | --- | --- |
| **Control plane** | Session index, routing, decision queue, delivery state, encrypted context capsules and memory. No code and no repository data in clear text | Small always-reachable service (Cloudflare or similar) | No separate encrypted control plane yet; Yonder hub supplies routing/session functions with local plaintext logs |
| **Execution plane** | Repositories, provider CLI logins, native provider sessions, the agents themselves | One or more always-on runners you control | Yonder hub + Jarvis ACP bridge (verified on this laptop); Jarvis executor (built; always-on deployment unverified) |
| **Clients** | Device keys, preferences and bounded encrypted caches; authoritative work stays on the runner | Laptops (Yonder, Jarvis desktop or VS Code), phone (web app, Telegram) | Yonder editor and Dispatch; Jarvis hosts and Telegram |

The control plane stores encrypted context, which is still data. It honours the practical constraint of no plaintext repository content, work data or provider credentials there. A literal prohibition on storing any code bytes also excludes encrypted transcripts containing code; choose redacted summaries and keep full context on the runner in that stricter mode. The runner holds the working files on infrastructure you authorize, including a rented VPS if you choose one. The laptop becomes a client, which makes resume on another laptop possible once that client supports attachment.

```mermaid
flowchart LR
    L[Laptop: Yonder or future Jarvis hub client] --> H
    P[Phone: Dispatch PWA] --> H
    H[Always-on Yonder hub + Jarvis orchestration] --> R[Agents, authorized repositories and provider credentials]
    L -. later: signed encrypted intents .-> C[Optional cloud routing + encrypted context]
    P -. later .-> C
    H -. outbound connection .-> C
```

Phase 1 uses direct tailnet attachment to the hub. Later cloud routing needs a gateway adapter; current Yonder clients do not automatically speak the proposed encrypted cloud protocol. The control plane can keep status visible during a runner outage, but work needing that runner pauses until it returns.

## Generic orchestration and specialized executors

The generic part should be a shared work contract: objective, acceptance criteria, repository or data scope, permitted actions, budget, decisions, evidence and continuity capsule. Jarvis owns that contract and the outcome ledger. Specialized executors implement capabilities: coding in Yonder/ACP first, then research or personal workflows through separately authorized integrations. A specialist returns a structured result and evidence references; it cannot grant itself more authority or promote its output into approved memory.

Start with one coding executor and one work item that survives a device switch. Keep specialist registration explicit about supported tools, input/output schema, credentials location and cancellation behavior. Add multiple concurrent specialists only after J3 measurement, J4 structured results and J5 validation are established; J6 supplies isolated coding worktrees. Provider choice and task specialization are separate decisions: switching Claude to Codex does not by itself create a specialist ecosystem.

The cloud may store result summaries and opaque evidence IDs or hashes. A client or authorized runner must fetch and verify the actual files on the execution machine; context-only storage cannot independently prove a patch or test result. No central model should inspect private source through the control plane unless you explicitly change that boundary.

## Design principles

1. **Attach, don't migrate.** A session lives on one runner. Every device connects to it; nothing is exported when you switch laptops. This is what Yonder's hub already does, and it avoids the hard problems: provider-native sessions, tool state and uncommitted files do not move between machines.
2. **Move work between runners only deliberately.** Moving means committing to a work branch, writing a continuity capsule (Jarvis missions already produce one) and starting a new native session on the target runner. It is never implicit.
3. **The runner authorizes every command.** The control plane relays signed client intents and holds no provider credentials. The runner verifies the enrolled device key, session, repository scope, action, authority ceiling, sequence and expiry before acting. Encryption alone does not stop a compromised relay from injecting commands. Revocations and authority policy remain durable on the runner; enrollment needs an existing trusted device or offline recovery key. A compromised relay can still deny service, expose metadata or serve malicious web-client code. Use a trusted installed client for strong key isolation; a PWA downloaded from that same compromised service weakens this threat model.
4. **End-to-end encrypt content.** Transcript text, capsules and memories are encrypted on the runner or client with device keys; the control plane stores ciphertext plus routing metadata (session ID, state, timestamps, which runner). This satisfies the practical no-plaintext-content boundary, not a literal no-data boundary; transcripts contain code and personal data.
5. **Cloud-connected runners dial out.** In option B, runners keep an outbound WebSocket to the control plane. No public inbound ports or port forwarding are needed. Option A retains the existing private tailnet listeners; Telegram uses outbound long polling.
6. **Authority stays with Jarvis's rules.** Approved repositories, remote ceilings, unattended refusals and stale-answer rejection apply to every channel. A new channel never gains more authority than Telegram has today.
7. **The first valid answer wins, everywhere.** A decision is sent to every attached device and channel; the first valid answer settles it and the others show it as answered. Yonder's `relay.rs` is a tested reference for these rules, and Jarvis J7 asks for the same.

## Architecture options

### Per-user machine attachment requirement

The [comparison](jarvis-yonder-comparison.md) records Yonder's configured SSH machines, hub attachment and multi-client sessions. The [bridge guide](../guides/yonder.md) requires the agent and provider setup on the selected execution machine; configuring this laptop does not install it remotely. Each user must be able to configure/select their authorized machines and attach to their sessions through these existing boundaries. Machine-owner permission and credentials on the execution host remain prerequisites, and a chosen runner must remain powered and reachable independently of that user's laptop.

This is a product requirement, not a claim of implemented multi-user onboarding or isolation. Yonder's shared hub token and fan-out to attached clients do not establish separate-user authorization. The [Jarvis authority documentation](../development/architecture.md) keeps provider credentials out of portable context and phone actions within an Ask/Auto ceiling; its host-local ownership does not coordinate different machines. The [server guide](../guides/server.md) also excludes automatic repository/native-session migration. User selection must preserve those limits, with explicit approval for each host and repository; it cannot grant ownership or copy credentials.

Before a shared hosted service is accepted, verify that one user can attach only to their authorized runners/sessions and cannot read or answer another user's decisions. Keep device revocation and stale-answer checks from phases 2 and 3, while treating user isolation as an additional acceptance requirement. The identity, onboarding and enforcement mechanisms remain design work; this update selects none. The signed-command and runner-side authorization prerequisite must cover the correct user's allowed machine/session scope as well as device authority. Neither a POC on `daos` nor moving routing to Cloudflare removes that prerequisite; the current trusted-hub trial does not demonstrate protection against a compromised relay.

### A. Tailnet only: hub on an always-on runner (recommended first)

Install the headless Yonder hub (`script/build-yonder-headless`) and the Jarvis bridge and executor on an always-on Linux runner. Laptops and the phone reach it over Tailscale, which this laptop already uses for the hub and Dispatch.

- **Delivers after deployment and acceptance:** requirements 1, 2 and 4 using Yonder clients. Requirement 3 has implementations in Dispatch, Web Push and Telegram. Jarvis desktop/VS Code hub attachment is additional work in phase 3.
- **New work:** choosing and provisioning the runner, J7 (Jarvis decisions and Autopilot inside the hub), and per-device tokens.
- **Cost:** one machine. No cloud service, and no new code in a control plane.
- **Limits:** every device must be on the tailnet; the runner is a single point of failure; there is no public webhook endpoint (which only matters for WhatsApp or other webhook channels).

### B. Cloudflare control plane plus runners (the stated idea, as a second step)

Evaluate a thin hosted control plane against the user's free-tier target. Earlier examples, Cloudflare Workers, Durable Objects and Access, remain candidates only: current service capabilities, availability, free-tier limits and cost at the intended multi-user load need verification before any selection or deployment. The earlier [storage](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/) and [WebSocket](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) references are research inputs, not proof that this design fits a free tier. Keep authorized execution runners separate, preserve replay/reconnect requirements, and do not infer that choosing cloud hosting provides user isolation or a CLI execution host.

- **Adds over A:** reachability without Tailscale, a public endpoint for webhooks and push, a place for encrypted memory that roams between runners, and resilience to a runner being offline (the queue and decisions are still visible).
- **Costs:** a new service to build, operate and secure. It is also a new trust boundary that Jarvis currently avoids by having no listener at all.
- **Do it when** option A shows a real need: devices that cannot join the tailnet, more than one runner, or a webhook channel.

### C. Run the work in the cloud (not recommended)

Clone repositories into managed cloud containers or sandboxes and run agents there. This avoids maintaining a dedicated runner host, but puts code and provider logins on hosted infrastructure. Choose it only if you explicitly relax that part of the constraint; option A can also use a VPS under your administration.

### Recommendation

**Choose A for the POC and evaluate B toward the desired free Cloudflare or comparable hosting direction, as an evolution rather than a fork.** Provider/product selection and free-tier feasibility remain open. Design the session and decision records in A so they can later move to the selected control-plane storage. Concretely:

- An append-only event log per session.
- A cursor per client.
- Decisions with an ID, a version, a scope and an expiry.
- Signed intents with a device ID, request ID and expected session revision; duplicate deliveries return the recorded result.
- Runner ownership with a lease and monotonic fencing token. A second runner cannot act on the same run until ownership is explicitly transferred and the old owner is fenced.
- Local tool effects recorded before acknowledging completion. After a crash, uncertain external actions are reconciled or sent for review; transport deduplication does not provide exactly-once execution of arbitrary shell commands or APIs.

## Messaging: WhatsApp, Telegram and the phone app

**Keep Telegram until the WhatsApp eligibility gate and phone acceptance pass.**

- **Official access is conditional.** The [WhatsApp Business Solution Terms](https://www.whatsapp.com/legal/business-solution-terms/) retrieved on 17 December 2026 restrict AI providers when AI is the primary functionality, but explicitly include an EEA/Brazil phone-country-code exception. This is not a blanket worldwide ban. Whether this personal agent-control service qualifies, and whether your actual account and recipient country codes are eligible, remain unknown.
- **Third-party software does not bypass eligibility.** Evaluate an official Business Solution Provider such as Twilio, or an automation tool using the official Cloud API. Obtain eligibility confirmation for the intended use before building. Twilio's [current fee guidance](https://help.twilio.com/articles/360037672734) also identifies AI-provider per-message fees and directs customers to Meta's changing country/rate list. Verify the selected provider's onboarding, opt-in, messaging windows, template approvals, webhook authentication and current costs at that point.
- **Keep the channel optional.** The [existing research gate](../research/competitors.md#whatsapp-feasibility) remains open. If eligible, start with generic notifications linking to Dispatch; avoid sensitive transcripts in message bodies. Add replies or approvals only after explicit sender binding, replay protection and the same decision rules as other channels. Notification-only use does not automatically escape AI-provider restrictions. Unofficial WhatsApp Web bridges remain outside the product plan.

A WhatsApp or Telegram integration introduces a trusted messaging adapter: it sees message plaintext and translates platform identity into runner authority. Host that adapter on the runner when the cloud must remain opaque. Hosting it in the control plane explicitly relaxes the context privacy boundary; choose this deliberately rather than claiming end-to-end encryption through a bot provider.

**The phone app is the better path, and most of it exists.** Yonder's Dispatch is already an installable web app with pairing, HTTPS, Web Push, thread reading and replies, approvals and voice. Make it the Jarvis/Yonder phone app by adding Jarvis's decisions, Autopilot status and missions to it (J7), rather than writing a native app. Build a native app only if the web app proves insufficient; the likely reasons would be background voice capture or iOS push reliability.

**Keep Telegram** as an available fallback outside the tailnet. It needs outbound polling rather than an inbound listener. Its real phone acceptance remains open, so reliability relative to Dispatch still needs measurement.

## Risks

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| Expecting context-only to continue work | The configured local hub/runner depends on this laptop; suspending it stops local work | Always-on runner (option A) before any control-plane work |
| The runner becomes a high-value target | It holds repositories and signed-in provider CLIs | A machine you own, a dedicated user account, tailnet-only listeners, Jarvis's approved repositories and ceilings, no Full access from remote channels |
| One shared hub token | Shared hub credentials lack a complete per-device revocation lifecycle; Dispatch uses paired cookies separately | Per-device tokens with listing and revocation before a second laptop joins |
| Hub token in the `ws://` URL | Query credentials can leak through URL logging; transport encryption currently depends on the tailnet | Keep the hub bound to the tailnet IP; prefer the existing bearer-header support in clients and request native TLS |
| Remote channels as injection paths | Phone messages, voice and later webhooks reach agents | Same ceilings as Telegram, stale and repeated answers rejected, deterministic spoken-consent checks (Yonder already does this) |
| Control plane sees metadata | Even with encrypted content, it sees session names, timing and states | Opaque session IDs, encrypted titles, minimal retention |
| End-to-end key management | A device holding keys can be lost; a new device needs keys | Per-device keys, pairing from an existing device, recovery key held offline |
| Third-party fork dependency | Yonder's roadmap is not yours | Integrate only over ACP; keep Jarvis usable without Yonder (Telegram, executor) |
| Provider account terms | Signed-in subscription CLIs on an always-on machine | Use your own accounts on your own machine; do not share logins across people; recheck provider terms when adding runners |
| Two devices act at once | Duplicate prompts or conflicting approvals | Runner-side request deduplication, atomic first valid answer, single-writer session ownership and fencing; test competing clients |
| Uncommitted work on the wrong machine | "Resume" on another runner silently lacks changes | Attach rather than migrate; explicit work-branch commits when moving runners |
| Runner loss and backup recovery | Session logs do not recreate uncommitted files, provider-native state or credentials | Encrypted backups on authorized storage, a tested restore drill, explicit interrupted/uncertain state and no automatic replay of side effects |
| Scope and cost | This is a platform, not a feature | Phase gates below; stop after any phase that does not move the metrics |

## Phased roadmap

Each phase ends with a gate you check on real devices, recorded in the [verification register](../verification/README.md). Later phases start only when the earlier gate passes.

These are deployment/integration phases, not a replacement for J1 to J8. Keep J3 outcome measurement, J4 structured results and J5 validation on the existing product track; J6 parallel execution remains gated on reliability. J7 supplies the phone-decision integration, and J8 supplies reviewed memory. The source audit does not establish that unchecked roadmap work is complete.

### Phase 0: Consolidate (initial slice)

- Run the newest Yonder build here. Built and installed from source on 17 December 2026 at `5e60370`; the hub was restarted and its saved session list preserved. See the comparison and [verification record](../verification/yonder.md#local-source-build-and-replacement-17-december-2026).
- Merge the Yonder bridge work into the main line and record the integration decision. Done: `5e88bb7` is in `devel`, and the decision (separate codebases connected over ACP) is recorded on the J7 merge gate in the [Autopilot roadmap](autopilot-roadmap.md#j7-answer-autopilot-from-the-phone-through-yonder-dispatch).
- Define the small engine interfaces needed by the bridge and runner. Extract stable modules from `apps/vscode/src` into `packages/core` incrementally when the integration needs them; the existing executor already runs without VS Code, so a full extraction is not a prerequisite for the first runner trial. The `/agent` brief reuses `apps/vscode/src/handoff-brief.ts` directly, so it needed no new interface; the runner-side interfaces wait for phase 1.
- Make the bridge's `/agent` carry the handoff brief instead of starting fresh. Done on 17 December 2026: `apps/executor/src/acp.ts` builds the brief from the previous provider's history and sends it with the next request until a turn completes; `apps/executor/src/acp.test.ts` covers it.

**Gate:** `npm run check` passes and the bridge tests cover the brief on `/agent`. Phase 1 (runner/POC host selection and deployment) is deferred; nothing for it was started.

### Phase 1: Work continues with the laptop closed

- Choose the POC runner from the candidates reachable without the VPN (see "POC options reachable without the VPN" below); the choice is open. `aramco-1` remains the earlier technical recommendation, subject to owner authorization and the readiness checks below. `daos` is deferred until VPN or office access returns. No candidate listed here is deployment permission.
- Install the headless Yonder hub, the Jarvis bridge, the executor if scheduling is needed, and the provider CLIs there, signed in under a dedicated user. Clone only the working repositories authorized for that runner. Verify that the headless build includes the required Dispatch features; the current build scripts distinguish headless and desktop feature sets.
- Point the laptop's Yonder at that hub. Retire the laptop's own hub, or keep it for laptop-local work.

**Gate:** start an agent task from the laptop, close the lid, see it finish on the phone through Dispatch and Web Push, then reopen the laptop and continue the same thread. This covers requirements 1, 2 and 3 on the tailnet.

#### Deferred POC option: "daos" (requires VPN or office access)

**Status:** deferred, not the assumed POC host. Reaching `daos` from the laptop appears to require the office network or VPN, which will not be available for the foreseeable future. Revisit this option if VPN or office access returns. The evidence below is kept for that case.

`~/.ssh/config` defines `daos` as `10.100.70.13` with user `mhakam`, and `daosroot` as the same address with user `root`. Both aliases appear in `~/.config/yonder/settings.json`; the earlier host inventory in this document records SSH-port timeouts for both. This identifies a configured endpoint, not the physical machine, its purpose or ownership. It was the strongest match for the user's wording, and the user accepted this endpoint as the proposed POC host on 17 December 2026; no acronym expansion or different host is inferred.

A follow-up bounded TCP probe of `10.100.70.13:22` on 17 December 2026 also timed out. The route lookup sends that address through the laptop's default Wi-Fi gateway (`192.168.100.1`), not through `tailscale0` or another tunnel interface. A plausible cause is that the host is only reachable from a network or VPN that was not active; this is unverified, and the probe does not establish that the machine is powered off. Establish a working network path before any readiness check.

If VPN or office access returns and the owner authorizes it, evaluate `daos` for the POC using the same power/network, capacity/architecture, Node/provider/Yonder/bridge installation, logout/service lifetime, phone and authority checks below. Those properties are unverified for `daos`. Phone reachability matters here too: a runner reachable only through a corporate network or VPN must still be reachable from the phone for the phase 1 gate. `daosroot` is not a recommendation to run agents as root. Record start/completion and suspend evidence on whichever POC host is explicitly chosen. The later hosted control plane would coordinate users' authorized runners; it would not eliminate these runner requirements or turn the existing trusted hub into a relay-resistant system.

#### POC options reachable without the VPN: checked 17 December 2026

A bounded TCP probe of port 22 and a route lookup from the laptop, with no VPN active, gave the following. No software was installed and no service changed.

| Option | Reachability without the VPN (observed) | Trade-offs for the POC |
| --- | --- | --- |
| `aramco-1` over the tailnet | Port 22 open through `tailscale0` (`100.88.100.1`); read-only SSH returned the hostname of the HP Z8 workstation and about 11 days uptime. In this laptop's `tailscale status` it appears as `hpc-dev-01`, shared from another user's tailnet account | Strongest capacity and an existing x86-64 headless build. Depends on Tailscale staying available and on the machine owner's authorization; it is a shared workstation the owner controls, not your own machine |
| `acaiportal` over the public internet | Port 22 open on its public AWS address through the default Wi-Fi route; no tunnel involved | SSH is reachable without Tailscale. Reaching the hub from the phone the same way would mean a public listener, which the phase 1 "Keep listeners private" prerequisite currently excludes; that would need a separate decision. Needs an ARM64 Yonder build and a Node 22+ runtime isolated from its Node 18 workload; it already serves HTTP/HTTPS, so its owner must approve the extra workload. No Tailscale binary was found on its checked PATH, so option A's tailnet-only listener would need a different, owner-approved transport/TLS arrangement |
| Current `LOQ` laptop (local POC) | Local; Yonder `5e60370` and its hub already run here | No new host, no authorization from another owner, fastest to start. Proves the phone/Dispatch/Web Push and thread-resume parts with the lid open, but **cannot pass the laptop-closed gate** by definition. Useful as a step before a remote runner, not as the phase 1 result |
| New personal VPS | Not provisioned; nothing to probe | Your own machine with no VPN or third-party owner dependency. Requires a separate spending and provisioning decision, and a provider whose specifics need verification |

The phone does not appear among this laptop's tailnet peers (`tailscale status` lists only `loq` and `hpc-dev-01`). Any tailnet-based runner therefore still needs the phone joined to a tailnet that reaches it, or another approved transport, before the phone part of the gate can pass.

**Choice: open.** On the evidence, `aramco-1` is the strongest technical candidate and `acaiportal` the one least dependent on Tailscale; both need owner authorization. A local POC on the laptop can start now but leaves the laptop-closed gate unmet. You choose which option, or which sequence (for example, local first, then a remote runner).

#### Runner selection: inspected 17 December 2026

**Earlier recommendation: `aramco-1` for the first trial, conditional on the machine owner's approval.** It remains reachable without the VPN, but the POC host choice is now open (see the section above). Authenticated, read-only SSH reached the physical Ubuntu 24.04.4 x86-64 workstation through `tailscale0`. It has 48 logical CPUs, about 503 GiB RAM (495 GiB available), about 10 TiB free disk and almost 11 days uptime. The existing local `5e60370` headless artifact is static x86-64, so this candidate avoids an additional architecture build. Capacity is ample for a bounded coding task; GPU capacity is not a selection criterion. Uptime is evidence of recent availability, not proof of future power or network continuity. Ownership and permission to store personal repositories/provider credentials there are unknown.

| Candidate | Observed evidence | Trial assessment |
| --- | --- | --- |
| `aramco-1` | Key-based SSH works; physical x86-64 Linux; remote Tailscale reports Running/Online with no health warnings | Preferred technical candidate. Place both hub and execution here so neither depends on the laptop. Authorization, software and service readiness remain open |
| `acaiportal` | Key-based SSH works; AWS ARM64 Ubuntu VM, 4 logical CPUs, about 15 GiB RAM, 798 GiB free disk, 262 days uptime; HTTP/HTTPS listeners already active; Node 18.19.1 | Real alternative with long observed uptime, but needs an ARM64 Yonder build and Node upgrade/isolation. Existing server workload and ownership require approval; no Tailscale executable found on the checked PATH |
| Current `LOQ` laptop | Yonder `5e60370` and hub active; saved bridge sessions reference local `loq` | Useful client and baseline only. Running the hub or runner here cannot pass the laptop-closed gate |
| `old-laptop` | Configured in SSH and Yonder; its `.local` hostname did not resolve | Not a verified independent, reachable runner. Confirm identity, power and connectivity before reconsidering |
| `daos` (deferred) | `daos`/`daosroot` map to the same configured address; earlier SSH-port probes and a 17 December re-probe timed out; route uses the default Wi-Fi gateway, not a tunnel | Deferred: appears to need VPN or office access, which is not available. Revisit if that changes; owner authorization and runtime readiness also remain unresolved |
| Other configured hosts | `supermicro`, `cn01`/`cn02`, `bsgcluster`, `s-v8`, `mini-micro`, `nuke`, `macmini1`/`macmini2`, `dgx-spark`/`spark-islam`, `spark-twin-178`/`spark-twin-179`: SSH-port probes timed out from the current network | Configured alternatives, not verified available runners. These results do not establish that the machines are powered off |
| New personal VPS | No approved dedicated instance was established by this inventory | Fallback if permission for existing hosts is unavailable; requires a separate spending/provisioning decision |

Evidence came from `~/.ssh/config`, host resolution via `ssh -G`, `~/.config/yonder/settings.json`, local/remote `tailscale status --json`, route lookup, bounded SSH-port probes and read-only SSH checks of OS, resources, executable locations and service state. All 18 configured SSH aliases were checked. SSH used existing key authentication; credential contents were not displayed or copied, and provider credential/hub token files were not inspected. The laptop's peer status still reported `aramco-1` offline while SSH worked and the workstation reported itself online; verify actual phone connectivity rather than treating either status flag as the acceptance result.

Before any deployment, obtain confirmation for the concrete host, user account, disposable repository, provider login and service/network changes. Existing SSH access does not authorize those changes. The following prerequisites remain:

- **Host lifetime:** the owner must confirm continuous power/network and no scheduled shutdown or suspend during the trial. User lingering is currently `no`; `systemctl --user is-system-running` reports `degraded`. Resolve the failed-unit cause and choose an owner-approved service lifetime that survives logout/reboot. Static sleep targets alone do not establish the sleep policy.
- **Runtime:** no Node, Yonder or provider CLI was found on `aramco-1`'s checked SSH PATH; no Yonder hub unit, Jarvis ACP installation or machine-server files were found in the checked standard user locations. This is not a whole-disk absence claim. After approval, use Node 22+, Git, a matching Yonder hub/headless binary, the bridge with its sibling SDK, and separately signed-in provider CLIs under a dedicated unprivileged account. Verify hub and Dispatch HTTPS/push on that host; laptop installation evidence does not cover it.
- **Isolation and authority:** use a disposable repository explicitly authorized for this runner, private state directories and Ask mode with one-time tool approvals. Keep unrelated host data and production credentials outside the runner account's reach. The ACP bridge does not automatically enforce all repository/unattended policies from Jarvis's other hosts, and Autopilot, schedules and failover are not all exposed through ACP. Their integration gates remain separate.
- **Phone and transport:** arrange owner-approved tailnet access and TLS for the runner's own hostname, with separate pairing credentials. Do not copy the laptop's certificate/key or assume its existing phone pairing applies. Verify phone reachability independently of the laptop, push delivery, and reconnect after logout/restart. Keep listeners private; public relay exposure is outside this trial.
- **Relay trust:** this first trial trusts the hub on the runner. Current bearer-token/ACP transport does not establish the proposed signed-intent protocol. Protecting execution from a compromised relay requires signed commands verified on the runner against enrolled devices, repository/action scope, authority, sequence and expiry, with revocation and replay rejection. Encryption alone is insufficient; a successful continuity trial does not pass this later security gate.

Acceptance should record a bounded agent task's start and completion timestamps on the confirmed, authorized POC runner, including evidence of work completed during actual laptop suspend. From the phone, observe completion and receive Web Push, then reopen the laptop and continue the same thread without export. Confirm hub/runner survival of SSH logout before closing the lid. An approval wait must remain visible and answerable from the phone. No migration of old native sessions is assumed; start a fresh trial thread. A simple ACP coding turn proves phase 1 continuity only; answering a real Autopilot gate remains phase 2/J7 acceptance.

**Selection state:** choice open among the no-VPN options above; nothing provisioned or trial-ready. If `aramco-1` is chosen, you and the machine owner must authorize its use; if that is declined, select a separately approved personal runner instead of silently using `acaiportal` or another shared host. This investigation installed no software, changed no services and ran no provider task.

### Phase 2: Jarvis decisions on every surface (J7)

- The bridge reaches the Jarvis host that owns Autopilots and missions on the runner (local IPC, no new listener).
- Autopilot status, gates and decisions appear in hub threads and in Dispatch. Answers carry the same ownership and staleness checks as Telegram buttons.
- One decision fans out to Dispatch, Web Push and Telegram, and the first valid answer wins.

**Gate:** answer a real Autopilot gate from the phone. Telegram shows it as answered, and a repeated answer is rejected.

### Phase 3: Any laptop, any device

- Per-device tokens with names, last-seen times and revocation, for the hub and Dispatch. Propose this upstream, or add it in the Jarvis-side gateway if upstream declines.
- Install Yonder or Jarvis on the second laptop and pair it from an existing device.
- A remote hub client and session index in Jarvis: what is running, where, what waits for you. Yonder can already attach to a hub; installing Jarvis alone does not implement this. Add attach, replay cursors, replies and approvals to the desktop/VS Code client so the second laptop can use either product.

**Gate:** resume a running session from a second laptop in seconds with no export. Revoke one device and confirm it is locked out while the others keep working.

### Phase 4: Context that roams (J8 and roadmap item 3)

- Wire the existing `catchup/memory.ts` into a memory vault with manual save, search and delete, scoped per workspace or personal.
- Continuity capsules and memories become the portable "context" this idea is about, encrypted end to end and stored on the runner first.

**Gate:** a capsule moves a task between two runners, or between providers, with no credentials or unapproved memories included.

### Phase 5: Evaluate the target hosted control plane after POC gates

- Evaluate free Cloudflare or comparable hosting for the session index, decision queue, delivery state and encrypted capsules/memories. Worker/Durable Object/Access examples remain unselected; specific service capabilities and free-tier limits need verification.
- Runners dial out to it. Select authentication and per-user runner/session authorization before allowing shared hosted access; the mechanism remains open.
- Encrypted or generic Web Push sent from the control plane, so notifications survive a runner outage. Keep Telegram on the runner unless you explicitly permit a trusted cloud adapter to read its content.

**Gate:** with the runner offline, the phone still shows the last state and the waiting decisions. When the runner returns, a still-valid queued answer is deduplicated and applied once to the decision record. Expired answers require a fresh decision; uncertain tool effects require reconciliation. An audit of stored data and logs shows no plaintext code, transcripts or provider credentials. Test disconnects, duplicate messages, conflicting answers, revoked devices and a stale runner trying to reclaim ownership. Verify separate users cannot access each other's unauthorized machines, sessions or approvals, and verify the selected hosting fits the intended free-tier workload before calling that target met.

### Phase 6: Channels and a native app (conditional)

- Run the WhatsApp eligibility gate for the selected official provider and actual account/recipient regions. Begin with generic notifications only if eligible; consider commands after the same authority and stale-decision tests as Dispatch. Otherwise keep the channel disabled.
- Build a native phone app only if the web app shows measured gaps: push reliability, background voice or capture.

## Decisions that are yours

- **POC host (no VPN dependency):** choose among `aramco-1` (tailnet), `acaiportal` (public SSH), a local laptop POC that leaves the laptop-closed gate unmet, or a new personal VPS. Also decide how the phone will reach the chosen runner, since it is not currently on this laptop's tailnet. Confirm whether "no VPN" also excludes Tailscale.
- **`daos` (deferred):** the configured `daos` endpoint (`10.100.70.13`) is kept as an option to revisit if VPN or office access returns; its owner and authorization are still unknown.
- **Hosted target and multi-user scope:** choose Cloudflare or a comparable provider after free-tier/capability verification; decide which users and owner-authorized machines the shared service must support. Authentication, onboarding and user-isolation mechanisms remain unresolved.
- **Phase 1 deployment authorization:** proposed `aramco-1`; you and its owner confirm account, repository/credential placement and service/network changes before deployment.
- **Whether Yonder becomes the primary editor and runtime,** with the Jarvis desktop and VS Code kept for orchestration views, or whether both stay first-class.
- **How far to depend on Yonder's maintainer,** and whether to upstream per-device tokens and hub TLS.
- **WhatsApp account/provider and recipient regions,** then whether to implement it after eligibility and cost checks.
