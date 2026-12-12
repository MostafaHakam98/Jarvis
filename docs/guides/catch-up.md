# Catch-up: return to your projects with clarity

Catch-up answers three questions when you come back after an hour or a week: what meaningfully changed in the projects you follow, what needs a decision from you, and where you can resume. It runs only when you open it, reads local evidence on this computer, and ends with a clear point where you can stop. The design and its rules are in the [Catch-up plan](../product/catch-up.md).

## Open it

**Catch-up** in the Jarvis workspace bar (VS Code panel or desktop app) is a toggle. On, it shows the review as a panel docked beside your chats; off, the workspace is just chats again. In a narrow window it takes the chats' place instead, and picking a chat, opening a new one or resuming a project switches back. Hiding it keeps the review exactly as you left it (scroll, opened cards, what you marked seen) and showing it again never re-collects; if the check is more than ten minutes old, a banner offers **Refresh**. The toggle is remembered across restarts. Escape or the panel's close button hides it, and **Catch-up** on any task receipt in a reply shows it. The first time, pick the projects to follow: the open folder is preselected, the selection from the [project-catchup skill](project-catchup.md) is offered, and folders you worked in recently (Claude and Codex sessions from the last 14 days) are listed unchecked. Smoke-test folders and your home folder are never offered. Change the list later with **Projects**, which also sets the order used to break ties.

## Reading the review

- **The header** says how many projects you follow, how many changed and how many need your choice, when it checked, and when you last finished a review. **Coverage** lists the sources read: Git (read-only), this installation's Jarvis chats, and Claude and Codex sessions. A source that could not be read is shown, never counted as quiet.
- **The horizon line** shows every followed project as a token. The shape carries the state (◆ needs your choice, ● ready to resume, ◌ waiting, ▬ quiet, ▲ unknown, ◐ parked); colour only reinforces it. Selecting a token opens its card.
- **Your next move** is one card with room to breathe. **Also changed** shows at most two more. **Everything else** accounts for the remaining projects in compact rows grouped as more that changed, could not check, waiting, quiet and parked.

Each card shows what changed since you last marked it seen (or a first look), one open item, and one next action. Facts carry a tag: **observed** means Jarvis read it (Git state, a chat waiting in this window); **reported** means an agent said it (a task receipt) and Jarvis did not re-run it. Old green tests never verify today's tree. Three foldouts keep detail out of the way:

- **Why this first?** The order is fixed and explainable: your pin for today, then decisions, then changed work, then coverage gaps, waiting and quiet. Activity volume, age and file counts never raise priority.
- **When you left** gives the goal, the last result, what is verified and the open question, each with its source. **Write a note** sets the goal in your own words; Catch-up shows it and never rewrites it.
- **Evidence** lists the Git facts and the conversations used, with a copy button for each source path.

## Three views

- **Review** is the calm, ordered read described above. Each card's **Updates** foldout lists its handoffs one line each, newest first; expand a line for the full receipt (Changed, Checks, State, Evidence and its actions), **Copy** it, or **Resume from here** to start a draft from that older handoff.
- **Board** shows every project in lanes: **Focus** (pinned for today), **Up next** (decisions and changed work), **Waiting**, **Later** (parked) and **Quiet** (no change, or not checked). Drag a card to Focus to pin it, to Later to park it, or onto the **Done** bar at the bottom (always in reach while dragging) to tick its open actions and mark it seen. Dragging within a lane sets your order. Waiting and Quiet follow each project's state, so dropping there only releases a pin or a park. Every move also has a button, and Alt+Arrow keys reorder from the keyboard.
- **Handoffs** gathers **Open actions** from every project's latest handoff: tick one when it is done, drag (or Alt+Arrow) to set your priority, and find today's ticks under **Done today** to undo them. Below, **All handoffs** is the timeline across projects, grouped by day and filterable by project. **Copy standup** copies yesterday's and today's handoffs, one line each, plus what is open.

## When handoffs age

A project's current handoff is its newest receipt in any conversation. A later prompt or a newer conversation without a receipt never hides it; the card says how old it is ("2 prompts since", "1 newer conversation since"). Long conversations are scanned completely for receipts (up to 64 MB each), so pasted screenshots cannot push a handoff out of view. Older receipts stay in the timeline as superseded history; only the newest one creates open actions.

When you have handled a decision or a next step, **Mark done** (on the card, in the timeline or as a tick in Handoffs). Jarvis remembers it for that receipt: the card stops asking for your choice, and a new handoff brings new actions. **Undo** brings it back. Done is separate from **Mark seen**, which only says you read the snapshot.

## Acting on a card

- **Resume** prepares a short context packet (goal, repository state, the last receipt labelled as a claim, the next step) and shows it as an editable draft. For the open folder, **Open in a new chat** or **Continue last chat** puts it in the composer of a chat that opens beside the panel; nothing is sent until you press Send, with that chat's own permission mode. For another project, **Open <project>** opens it (VS Code: a new window; desktop: switches folder only when no chat has running or queued work) and the draft waits in that project's composer for 15 minutes, and is also on your clipboard. If the repository moved after the check, the packet says so.
- **Later** parks a project until tomorrow morning, next week, until something changes, or until you bring it back. Parked projects stay listed, without reminders; a decision still counts.
- **Pin for today** puts one project first for the rest of the day.
- **Mark seen** remembers this card's captured state. Work that lands after the check stays new, even in the same file. **Mark these N seen** applies only to the cards shown. Opening, reading or finishing never marks anything seen.
- **Finish reviewing** shows a short recap: what you marked seen, what is still new, what waits on others, your next move and what was not checked. **Close** hides the panel.

If a chat finishes while the review is open, a banner offers a refresh; cards never reorder while you read. With four or more first-look projects, **Start from today…** acknowledges all current states after a confirmation, so later reviews show only what is new. **Copy as text** copies the whole review as plain text.

## Task receipts

Agents end substantive work with a task receipt (installed by the [project-catchup skill](project-catchup.md)). Jarvis draws it as a card: status, what changed, checks with observed or reported tags, state, open items, evidence links and the next step. **Copy** copies it as Markdown. Catch-up reads the newest receipt of each conversation; when the **Open** field names you ("You choose…"), the project shows as needing your choice. Listen skips the receipt. Older `Task handoff v1` blocks render the same way.

## Privacy, storage and limits

The ledger (followed projects, acknowledgements, pins, parking, done actions, your action order and the last 30 reviews) is a private file, `catchup/ledger.json`, in the Jarvis profile storage, written atomically under a lock so two windows merge rather than overwrite. A damaged ledger is reported and left untouched; move it aside to start fresh. No model is called, nothing leaves the computer, and no command from a transcript is ever run.

Collection is bounded: the newest six conversations per source and project from the last 14 days, the start and the last 3 MB of each transcript, 96 MB of reads in total, a streamed receipt scan of long transcripts (64 MB each, 384 MB in total), and 200 fingerprinted uncommitted files per repository. Hitting a bound is reported as partial coverage. Not covered yet: mission, job and recovery state, CI results, Antigravity sessions outside Jarvis, other computers, and model-written summaries or digests (later slices of the plan).
