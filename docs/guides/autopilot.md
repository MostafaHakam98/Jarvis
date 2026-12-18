# Autopilot

Autopilot carries a repository through a roadmap to an endpoint you define, for hours or days, while you do something else. Before starting, you decide which situations Jarvis handles by itself, which it reports, which it asks you about, and which stop everything. Each roadmap item runs as a [mission](missions.md): a read-only plan, then one step at a time, with checks Jarvis runs itself. Autopilot answers or escalates each mission's decisions by your rules. It refers to the roadmap and keeps it current, paces work against your plan quota, asks a second model to review each item, commits finished items, waits at the gates you set, and finishes when the endpoint check passes.

Autopilot runs in the desktop app, the VS Code extension and the [server executor](server.md). It needs a paired Telegram account, which is where it asks and reports, and an approved repository. Open it with **Autopilot** in the workspace bar. The pane docks beside your chats; closing it never affects running work.

## Chat while it works

Chats in the same repository automatically receive fresh context from its running or paused Autopilots before each message is delivered. Ask what is ready, why an item is waiting, or **“Run the forms locally so I can view them; give me the URL.”** The chat sees the endpoint, roadmap progress, working checkout, current mission steps and checks, recent results and notes. A notice in the conversation identifies the Autopilot context used. Queued messages and **Send now** refresh it when delivered. Native provider commands such as `/compact` pass through without added context.

**Chat about this** on a card opens a separate chat linked to that run without sending a request. Reopening the card returns to the same chat, and the link survives reloads and follows the run after it finishes. Open the run's repository first. If the run is removed, ownership changes, or repository approval is revoked, a linked request waits rather than running without its context; open a regular chat to start unrelated work.

Autopilot continues independently. This chat uses its existing permission mode: context grants no additional access. For local previews the agent is instructed to inspect the actual worktree, reuse an existing server when possible, bind to loopback, verify the response and return a URL. The preview can contain unfinished work. With a remote host, the URL belongs to that host and may need port forwarding.

Chat messages do not change Autopilot's plan or answer its decisions. Use its controls for those actions. While it is running, the chat is instructed to avoid edits, commits and branch changes that could race with its work; pause Autopilot before requesting those changes.

## Define it with Jarvis

**New Autopilot** asks one question: what do you want done? **Suggest everything** has an agent read the repository (read-only, with your own sign-in) and suggest every field of the form:
- **What it fills in:** the endpoint, your existing roadmap file and the one section to work on (or a written roadmap with gates), the done-when command it finds in `package.json`, the Makefile or CI, the endpoint criteria, standing instructions with interruption handling, the rules (a preset plus changes, each with a reason), the reviewer and fallbacks, a branch that follows your repository's naming, and the limits.
- **Editing:** suggested fields are marked in violet until you change them. Edit anything.
- **Questions:** Jarvis lists the questions it would ask. Answer them in the box and choose **Suggest again**. Fields you edited stay as you wrote them.
- **Fill it in myself:** skips the suggestion. The templates are **Work through a roadmap**, **Reach an endpoint at work** and **Make it green**.
- **From the phone:** `/autopilot draft <repository> -- <what you want done>` saves the suggestion as a draft (not started) for you to review in the pane or start with `/autopilot start`.

The editor has six short sections:

1. **Endpoint.** What finished looks like, optional endpoint criteria, and a **done-when command** (for example `npm test && npm run build`). Jarvis runs the command itself after every item has run. While it fails, Jarvis adds fix items, up to the round limit.
2. **Roadmap.** Write it in the editor (**+ Gate** buttons insert gate lines), or point to a file in the repository and, optionally, one **section** (heading) of it. A file is the source of truth: Jarvis re-reads it before every item, so your own edits steer the run, and it ticks items off and inserts the items it adds inside that section. The preview under the fields shows exactly what Autopilot will treat as work and as criteria.
3. **Standing instructions.** Sent with every step: conventions, things to avoid, and how to handle interruptions while you are away (login or VPN prompts, flaky tests, missing access).
4. **Agents.** The provider that does the work; fallbacks for when its quota runs out; a reviewer (a different provider) that checks each item read-only (it runs in plan mode whatever the Autopilot's edit setting, so it cannot edit or run changing commands, and a request to leave plan mode is declined without asking you); **edits and commands**; how much of each plan window to leave for you.
   - **Edit and run commands without asking (unattended).** The default once Auto is allowed, and the setting a multi-day run needs. Jarvis approves the agent's own requests (tests, builds, reading files), so nothing waits for your phone. It refuses, every time:
     - pushing, merging and rewriting history;
     - closing or merging MRs and PRs, and publishing;
     - deployments and `sudo`;
     - deletes outside the work, and piping downloads into a shell;
     - remote shells, and changes to your account files;
     - any path outside the repository (temporary folders aside).

     The agent sees the refusal and works around it or reports it. Codex keeps its own workspace sandbox (commands run without asking, no network: a command that needs the network asks Jarvis, which applies the refusal list); Antigravity stays in Auto (agy `accept-edits`: edits run, commands ask). Only the pane can choose this level: the phone and `/autopilot draft` never grant it.
   - **Edit without asking; ask before commands.** Claude steps wait for your phone at every shell command.
   - **Ask my phone before each edit and command.**
5. **When Jarvis comes back to you.** A preset (**Hands-off**, **Balanced**, **Close watch**) or a choice per situation; what happens when you do not answer; digests; destinations.
6. **Delivery and limits.** Commit each finished item (only the files the item changed), the branch, an optional after-item command, and the time, retry and fix-round limits. When the branch is checked out in another worktree, Autopilot works and commits in that worktree, including each item's roadmap tick, and leaves the main checkout alone (see [Safety](#safety)).

**Check readiness** shows what would block a start without changing anything. **Save and start** saves, then starts.

### Long design documents (for example the HIVE frontend roadmap)

Point Autopilot at the document and name the milestone heading, for example `docs/architecture/frontend-roadmap.md` with section `M5`. The match ignores case and punctuation, so `m5` finds the M5 milestone heading whatever dashes or emphasis surround it. A heading whose whole text equals the section wins first, then one whose first word equals it, so `M1` picks `M1 - Foundations` and not an earlier `M10 - Later`, and `Setup` picks `Setup` even after `Setup steps`. Only when no heading matches that way does Autopilot fall back to the first heading that contains the name. If the name still fits more than one heading, the preview and **Check readiness** warn, list the headings it matched and name the one Autopilot uses. To choose another one, type that heading's whole text as the section.
- Unchecked items are the work. `[~]` (partly done) is still work, and stays `[~]` until finished.
- A checklist under **Acceptance criteria** (or "Definition of done") is not work. Every step sees it as the section's criteria.
- Pointers (`[→]`, `[>]`) and items handed to other work ("Split to #113", "Owned by M2", "Moved to", "Tracked in") are skipped.
- Struck-through items (including `~~old wording~~: withdrawn`) are treated as dropped.
- An item's indented paragraphs go to the agent with it.

### Roadmap syntax

~~~markdown
- [x] Router and layout shell             done
- [ ] Settings page                       to do
- [-] Old carousel idea                   dropped
- [ ] Gate: Merge the settings MR on GitLab (until `git fetch -q origin && git merge-base --is-ancestor HEAD origin/devel`)
- [ ] Dashboard widgets
~~~

A **gate** is where you act outside the repository: merge on GitLab, get an approval, rotate a key. Nothing after a gate starts until it opens. Jarvis messages you when a gate is reached. If the gate has an `until` command, Jarvis runs it every 5 minutes and continues by itself once it passes. Otherwise, answer **Done, continue** or **Skip it** in Telegram or in the pane.

While working, an agent can propose roadmap changes: Claude and Codex in the `roadmapAdd` and `roadmapDrop` fields of their [step result](missions.md#step-results), Antigravity (and any step read through the text path) with `ROADMAP+ <new item>` or `ROADMAP- <existing item>` lines in its reply. Facts for later items work the same way (`notes`, or `NOTE+ <fact>` lines). Your roadmap rule decides whether proposals are applied (at most five per item). Questions in a step result are added to the Autopilot's activity log for you; the step does not wait for an answer. A step whose result Jarvis cannot read is handled like a failed step, by your failure rule: "Handle it" retries it with the reason, then sets the item aside.

### Validation contracts and gaps

Before the first item, a read-only drafting turn proposes testable assertions from the endpoint, its check and the selected section's acceptance criteria. Jarvis assigns IDs such as `A1` and saves the draft with the Autopilot. The separate **A section has a validation contract** rule approves them: Hands-off approves automatically; Balanced and Close watch ask you. The item-plan rule still controls each mission's plan. Approval holds the whole section, including independent items. Drafts, approvals and results survive a host restart.

Changing the endpoint, check, section or acceptance criteria requires approval through the contract rule again. Repository edits and agent proposals cannot directly change the approved assertions. Checking off a criterion does not remove it from the contract. Existing saved Autopilots without a contract use the new rule's safe default, **Ask me**, before starting their next item.

Workers receive the full approved assertions with each mission step. Their structured step results can list satisfied IDs in `claims`; text replies use `CLAIM+ A1`. Jarvis records known IDs with the item and contract revision. These are unverified worker claims, not a passing validator result.

After the section's work, a fresh validator inspects the code, tests and recorded host-run checks. It uses another configured provider with quota when available, falling back to the worker when necessary. Like the reviewer, it runs in read-only **Plan** mode, with no permission to edit or leave that mode. It reports every approved ID as met or unmet, with evidence. Missing, duplicate or unknown IDs, unreadable output and provider failures require a decision; none count as a pass. Validation also runs before a final review or publish gate, so you see gaps before acting on that gate.

The endpoint rule controls gap repairs. **Handle it** and **Handle and tell me** add a fix item for the gaps; **Ask me** and **Stop and ask** offer the choice. **Validation fix rounds** defaults to 2 (0 to 5), separately from endpoint-command fix rounds. Each repair gets another fresh validation. The last gaps stay visible on the pane card and in digests and Telegram decisions or notices while repairs run. Contract drafting and validation turns count in the run's cost total, separately from item costs.

A passing endpoint command cannot override an unmet assertion. When repairs run out, Jarvis waits for **Retry** validation or your explicit **Skip it** for the remaining assertions. This decision has no timeout default, and a skip records a partial outcome. Skipping a roadmap item alone does not skip its assertions. A new run keeps the approved contract when its inputs match, but resets its validation results, repair count and assertion skips.

## When Jarvis comes back to you

| Situation | "Handle it" means |
| --- | --- |
| A roadmap item has a plan | Approve it and start. |
| A risky step finished (checkpoint) | Continue to the next step. |
| A step keeps failing its check | Retry with the failure output, then set the item aside and move on. Set-aside items get a second pass at the end. |
| The agent needs information or access | Retry once, telling it to choose the most reasonable assumption and record it; then set the item aside. |
| Jarvis restarted during a step | Run the interrupted step again. |
| An item runs past its time budget | Extend once, then set the item aside. |
| The agent proposes roadmap changes | Apply them. |
| The reviewer asks for changes | Add a fix item right after it (one review round). |
| The endpoint check fails at the end | Add a fix item, up to the round limit; then finish and report. |
| A provider runs out of quota | Switch to a fallback, or wait for the reset. |
| A roadmap item finishes | Go on to the next item. |

For each situation choose **Handle it** (it appears in the next digest), **Handle and tell me** (a message right away), **Ask me** (that item waits; other items continue unless you choose to hold everything), or **Stop and ask** (the whole Autopilot waits).

- **If I do not answer within N hours.** After that time Jarvis takes the default above and tells you. With 0 it keeps waiting. Reminders repeat every half of that time, or every 4 hours when it waits indefinitely. Gates never time out.
- **Where questions go.** Questions arrive in Telegram with one button per answer (`/decisions` resends them; `/decide <id> <option>` answers by text). A chosen email address gets a copy. A Jarvis thread in [Yonder](yonder.md#thread-controls-and-boundaries) can answer them too, with `/autopilot decide <id> <option>`, and after `/autopilot notify here` it receives each new question itself, with Yonder's approval buttons and a phone push when there are one or two options. The first valid answer wins in every channel.
- **Digests.** Every N hours, a digest summarizes progress, what the work cost so far (see [What each item cost](#what-each-item-cost)) and what is waiting, but only when something changed. Quiet hours (`/routine quiet`) hold reports.

| Preset | Behaviour |
| --- | --- |
| Hands-off | Handles everything; waits only at gates. |
| Balanced (default) | Handles routine problems, tells you about failures and roadmap changes, asks when the agent needs information or the endpoint is not reached. |
| Close watch | You approve each plan, checkpoint, roadmap change and finished item. |

## The two shapes of work it was built for

**A frontend roadmap (for example HIVE).**
- **Setup:** choose *Work through a roadmap*, point it at `docs/roadmap.md`, add a done-when check, choose a reviewer and Balanced.
- **What Jarvis does:** each item sees the roadmap with its own position marked. Jarvis ticks items in the file, inserts the agent's additions after the item that revealed them, commits each item on your feature branch, and follows edits you make to the file mid-run. If the feature branch is checked out in another worktree, the roadmap file is read and ticked there and each tick is committed with its item. Ticks made outside an item (a gate that opens by its check or that you answer, an item you skip or retry, roadmap changes you approve later) are committed in that worktree as well, in a commit holding only the roadmap file. A tick made while an item is running or the Autopilot is paused waits for the next item's commit (or the end of the run), so the branch carries every tick unless you stop the run first, and the main checkout is never touched.

**An endpoint at work with interruptions (for example at Aramco).**
- **Setup:** choose *Reach an endpoint at work* and draft the workflow together with Jarvis. Put gates where you must act, such as merging on GitLab or an approval, and write in the standing instructions how to handle pop-ups, logins and flaky checks. Choose what stops the run, and how long Jarvis waits for your answer before taking the default.
- **Starting:** once started, it runs until the endpoint check passes, the time limit is reached, or a stop rule needs you.

## Before a real run

The **Ready for a real run** strip at the top of the pane shows what is missing, with the fix one click away:
- **Telegram in this window.** Autopilot runs in the window that holds the Telegram connection (Connections, then "Connect this chat"). In VS Code each folder window keeps its own Autopilots, so define the HIVE Autopilot in the HIVE window.
- **Your phone answers.** **Test my phone** sends a real question with a button; tap it in Telegram.
- **Edits without asking.** **Allow** sets "Phone requests may" to Auto. Without it, agents ask your phone before every edit and a run stalls while you are away.
- **Stays awake.** VS Code on Linux and the desktop app hold a sleep inhibitor while an Autopilot runs. Keep the laptop plugged in and the lid open; lid closure, manual suspend, shutdown, and closing or reloading the VS Code window still stop work. Nothing reruns by itself after a reload: the interrupted step follows the restart rule.

**Check readiness** in the editor (or **Start** on a card) also checks:
- **Repository:** that the approved repository is still at the path the Autopilot was created with. If the folder moved, the check blocks with "The approved folder moved. Recreate the Autopilot."
- **Providers:** that the providers you chose are signed in.
- **Power:** the power and automatic-sleep settings.
- **Working tree:** that it is clean when items are committed (the branch worktree when the branch is checked out in one).
- **Working folder:** with commits on, a main checkout that has uncommitted changes and is on another branch than the Autopilot's blocks the start, because starting would switch its branch under your changes. The check offers **Start in a new worktree**: one click creates a branch worktree at `.tmp/autopilot-<name>` and starts the run there (see "Branch worktrees" under Safety). In the editor, **Start in a new worktree** first saves the settings currently in the form, like **Save and start**, so edits you made after the check are kept; on a card or from the phone it uses the saved settings. The card then shows the working folder.
- **Branch:** that the branch is not a protected one.

## Quota

Every background turn reports the provider's plan windows. Before each unit of work, Jarvis checks them:
- **Reserve:** a provider at or above (100 minus your reserve) percent of any window is not used, so part of your plan stays yours.
- **Refusals:** a usage limit that refuses a turn never counts as a failed attempt. The step returns to pending, and Jarvis continues at once on a fallback provider. If every provider is out, it waits for the earliest reset (unknown resets back off from 20 minutes up to 4 hours).
- **Accounts:** a provider with [several accounts](../../apps/vscode/README.md#several-accounts-and-usage-limits) first moves the refused turn to its next signed-in account, inside the same step. Autopilot sees a refusal only when every account of that provider is out, and never has its provider or reviewer changed by the chat.
- **Switching back:** it returns to your primary provider as soon as that provider has quota again. Each step is briefed from the durable mission record, so changing provider loses no context.

Plain missions also stop failing on usage limits now: they wait for the reset.

## What each item cost

Every agent turn Autopilot runs for a roadmap item (planning, each step and its repeats, the review) is kept in the Autopilot's durable record with the provider that ran it, its wall time, and the tokens and cost the provider reported. Turns are kept per mission step and summed over every pass of the item.
- **Unknown stays unknown:** a turn whose provider reported no token counts (Antigravity does not always report them, and a turn that fails early may report nothing) adds to the turns and time, not to the tokens. Totals say how much is missing, for example `12.3k tokens + unknown (1 of 4 turns unreported)`. Items that ran before this record existed show `usage not recorded`. Nothing unreported is counted as zero.
- **Tokens:** the provider's own counts for the turn, input and output; Claude's input count includes prompt-cache reads and writes. A cost in US dollars appears only where the provider reports one (Claude does, as an estimate even on a subscription plan).
- **Retries:** turns that repeated a step of the item: repair attempts, retries, restarts and second passes. A turn a usage limit refused counts as a turn, not as a retry.
- **Step results:** how each run of a step had its result read, kept with the step next to its turns: JSON (the provider's structured result), text (the `STEP RESULT` line) or unreadable. See [Step results](missions.md#step-results).
- **Review verdict:** approved, changes, not reviewed (the reviewer could not review the changes) or skipped (no reviewer had quota, there were no changes, or the review failed), with the reviewer.
- **Waiting for you:** the time the run spent with at least one question or gate waiting for you; questions that overlap count once.
- **Agent time and Jarvis work:** agent time is the wall time of the agent turns; Jarvis work also includes Autopilot's own checks and commits.

The card shows the Autopilot total and the time waited under its summary line, and each item's cost under **Roadmap, activity and rules**. Digests and the final report add a "Cost so far" line and each item's cost.

**The outcome report.** `/autopilot report <name>` sends it as Markdown, during a run or after it: the result, run time, Jarvis work and time waiting for you, the total, the cost per accepted item, then the accepted, set-aside, dropped and still-open items, each with its tokens, turns, agent time, wall time, retries, providers, how its step results were read, review verdict, mission verdict and commit. The cost per accepted item is given twice: all recorded work (set-aside and dropped items included) divided by the accepted items, and the accepted items' own average; both read "at least" when some usage is unknown. A report too long for three messages arrives as a file.

A finished card (done or stopped) has **Copy report**, which puts the Markdown on the clipboard, and **Save report…**, which asks where to save it (starting in your home folder in VS Code and in Documents in the desktop app). Jarvis never writes the report into the repository: a save path inside the repository or its branch worktree is refused.

## Safety

- **Pushing and merging:** Autopilot never pushes or merges by itself. Your after-item command may (for example `git push -u origin HEAD`), and gates are where merges happen.
- **Branches:** it never commits to `main`, `master`, `devel`, `develop`, `staging`, `production` or `release`. With commits on, each commit contains only the files the item changed: files you had changed or staged before the item stay out of it (and stay staged). A checkout with more than 5,000 uncommitted files is not committed, because the item's own changes cannot be told apart. With pushing allowed, a push must name a feature branch or be on one; force pushes, deletions and protected branches stay refused. Branch protection on the server remains the real safeguard.
- **Branch worktrees:** when commits are on and the branch is checked out in another worktree, Autopilot plans, runs missions, reviews, reads and ticks the roadmap, and runs the after-item, gate and done-when commands in that worktree. It commits each item there, including its roadmap tick, and never modifies the main checkout. Roadmap ticks Autopilot makes outside an item (a gate that opens by its check or that you answer, an item you skip or retry, roadmap changes you approve after an item) are committed too, in the same worktree, in a commit that contains only the roadmap file; anything else you had staged stays out of it. A tick made while an item is running, or while the Autopilot is paused, waits: it is committed with the next item (after you resume, if the Autopilot is paused), or in a roadmap-only commit when the run finishes. If you stop the run instead, the waiting tick stays uncommitted for you and the log says so. Ticks are never committed on a detached HEAD, a protected branch or a branch other than the Autopilot's: the tick stays uncommitted for you and the log says why. A tick is committed only while the roadmap file differs from its last commit by Autopilot's own changes alone: if you edited the file yourself (before the run or during it), the file and its ticks stay uncommitted for you and the log says so. A new run never commits a tick a stopped run left waiting. The roadmap file must be inside that worktree, and the worktree must be inside the approved repository folder: a branch worktree elsewhere blocks the start, and missions never run there. The working folder is fixed when the Autopilot starts. If that worktree is removed or moved, the branch shows up in a worktree while the run works in the main checkout, or Git cannot list the worktrees, Autopilot pauses and tells you; it never falls back to the main checkout. The same holds before the start: if Git cannot list the worktrees, **Check readiness** blocks the start and says why. Restore the worktree and resume, or stop and start again to work where the branch is now.
- **Dirty main checkout:** Autopilot never switches the branch of a main checkout that has uncommitted changes, and never stashes, resets, stages or commits your changes there. When the main checkout is on another branch, the start is refused and the readiness check offers **Start in a new worktree** (or `/autopilot worktree <name>` from the phone). From the editor it saves the settings in the form first; from a card or the phone it uses the saved settings. That action runs `git worktree add` at `.tmp/autopilot-<name>` in the repository: on the Autopilot's branch when it exists, or on a new branch made from the main checkout's HEAD commit. It refuses if `.tmp/` is not ignored by Git (add `.tmp/` to `.gitignore` first), so the worktree never shows up as untracked files; it refuses if a worktree already exists at that path; and it refuses before creating anything if `.tmp` or the worktree path resolves outside the repository (for example, `.tmp` is a symlink to another folder). Your uncommitted changes are not copied into the new worktree. The run then plans, works and commits there as described under "Branch worktrees", and the card shows the working folder. The new worktree has no installed dependencies (`node_modules`, virtual environments, build folders), so a verification, after-item or done-when command may need an install step first. A main checkout that is already on the Autopilot's branch is not blocked: it only gets the usual "Working tree" warning, and the item commits leave your earlier changes out.
- **Edits and tools:** it stays within your phone permission ceiling: anything beyond "Ask" requires "Phone requests may: Auto" in settings. Unattended runs are approved by Jarvis within the refusal list above. Agents run in the approved repository, or in the branch worktree when there is one, and are told not to push, merge, deploy or contact anyone. A session refuses a folder that is not a registered worktree of the approved repository.
- **Commands:** done-when, gate and after-item commands run like verification commands: in the repository (the branch worktree when there is one), with a time limit, and without `JARVIS_*` variables (the bot token and SMTP credentials).
- **Untrusted text:** text from the repository or an agent cannot change your rules. Roadmap proposals and review findings become items only by your rules, and every answer Jarvis takes for you is logged and reported.
- **Moved repository:** a running Autopilot whose approved repository is revoked or moved pauses with "The repository approval changed." and reports it on Telegram. To keep working after a move, open the moved folder on the computer and choose **Re-approve here** in **Connections**, in the desktop app or VS Code (source only, not yet in an installed build). It is offered only when the folder's first commits and remote match the recorded approval. Telegram and the phone can never approve or re-approve. Re-approval changes only the approval: an Autopilot created at the old path still refuses and must be recreated for the moved folder. See [hourly repository updates](telegram.md#hourly-repository-updates) and [after you move a project folder](recovery.md#after-you-move-a-project-folder) for when the offer appears.
- **One per checkout:** only one Autopilot can run in a checkout at a time.
- **Stopping:** **Stop** aborts the open missions; changes already made stay in the repository. **Pause** lets the current step finish and starts nothing new.

## From the phone

~~~text
/autopilot list | show <name> | start <name> | pause <name> | resume <name> | stop <name>
/autopilot report <name>     outcome report: items by outcome, what each cost, time waiting for you
/autopilot worktree <name>   start in a new branch worktree under .tmp/
/autopilot new <name> <repository> -- <endpoint>
- [ ] first item
- [ ] Gate: merge on GitLab
/decisions        everything waiting for you, with buttons
/decide <id> <option>
/agenda           includes running Autopilots
~~~

`/autopilot new` uses the Balanced rules without commits; the full options are in the pane.

`/autopilot worktree <name>` starts the Autopilot in a new worktree on its branch at `.tmp/autopilot-<name>` when your main checkout has uncommitted changes on another branch; your changes are left alone. When `/autopilot start` is refused for that reason, its reply suggests this command.

In [Yonder](yonder.md#thread-controls-and-boundaries), a Jarvis thread's `/autopilot` shows the same Autopilots and their waiting decisions from the host that holds Telegram on that machine, and `/autopilot decide <id> <option>` answers one of them. The answer goes through the same checks as a Telegram button: only your own Autopilots, only a decision that is still waiting, only an option it offers, and only once. The question's Telegram buttons are then retired and its message shows the outcome. With `/autopilot notify here`, that thread also receives each new question as it is asked; a question answered in Telegram or the pane is marked there as no longer waiting. Starting, pausing, resuming and stopping stay in Telegram and the pane.

## Is a web UI the right surface?

For now the Autopilot pane in the desktop app and VS Code is where you define and watch work, and Telegram is the remote surface: questions with buttons, digests, and every control. A connected web or phone app would need Jarvis to accept connections from outside. Jarvis deliberately has no public listener, and the executor starts none. Doing it safely requires device pairing and revocation, transport security, and protection against stale approvals ([roadmap item 5](../product/roadmap.md#5-first-party-companion-app-and-device-handoff)). The recommended next step is a read-and-answer companion page served by the executor on a private network (for example Tailscale), built on the same snapshot the pane renders.

## Proving it with your own accounts

`node --import tsx scripts/autopilot-live.ts` runs a real Autopilot with your Claude login doing the work and Codex reviewing (`... codex` swaps them). It runs in a throwaway Git repository under `.tmp/autopilot-live/`, with a sectioned roadmap, a gate with a check, a done-when command, per-item commits and the endpoint check. It uses a small amount of plan quota and writes `result.json` next to the repository.

## Limitations

- **One item at a time:** one item runs at a time per host. Parallel items in isolated worktrees are future work.
- **Reviews:** a review covers the item's diff (truncated at 24,000 characters) and new file names, not the whole project.
- **Real-account proof:** proving Autopilot with real provider accounts, a real phone and a multi-day unattended run is listed in the [verification register](../verification/README.md).
- **Host must stay up:** the host must stay on and awake. Use the [server executor](server.md) to work with the laptop off.
