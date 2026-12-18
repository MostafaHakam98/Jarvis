# Mission control

Available from 0.12.0. A mission turns an objective into an approved plan, then runs one step at a time on the selected host with the provider you chose. Jarvis runs each step's verification command itself, so the outcome report separates **verified** work (a command passed) from work the agent only **claimed** to finish. Missions run in the desktop app, the VS Code extension and the [server executor](server.md), and share the single work slot with [scheduled jobs](jobs.md).

## Start a mission

~~~text
/mission new fix-paging jarvis -- Fix the off-by-one on the last page of search results.
- Pagination tests pass
- No API changes
~~~

Lines that start with `- ` become acceptance criteria. In the desktop app or VS Code, open **Routines** and choose **New mission** instead. New missions use the agent and mode of the chat connected to Telegram, within the phone permission ceiling.

## Lifecycle

1. **Plan (read-only).** The agent runs in Ask mode and is told not to modify anything. It returns 1 to 8 steps (up to 12 with a larger budget), each with optional dependencies, a deterministic verification command, a checkpoint flag, an optional final verification and risks.
2. **Approve.** Jarvis sends the plan with every verification command. Approving allows Jarvis to run those commands in the repository. Choose **Re-plan** (`/mission replan <name> -- <notes>`) to ask for changes.
3. **Execute one step at a time.** Each step starts a fresh agent session briefed with a compact capsule: objective, acceptance criteria, constraints (stay in the repository, do not push, merge, deploy or contact anyone) and the recorded results of earlier steps. Raw transcripts are not passed between steps.
4. **Verify.** After the agent reports the step done (see [Step results](#step-results)), Jarvis runs the step's command with a 10-minute limit. The command's exit code decides **verified** or **failed**. A failed check gets one automatic repair attempt, briefed with the command's output; after that, Jarvis asks you.
5. **Checkpoints.** Steps flagged as checkpoints pause afterwards for **Continue** or **Abort**.
6. **Finish.** When all steps are done or skipped, the final verification runs. The outcome report lists each step as verified, claimed (not independently verified) or skipped, with commands and exit codes. Its verdict is `verified`, `partially verified` or `unverified`. The report goes through the same durable outbox as job reports. Missions never push or merge.

An agent that reports the step blocked stops the step and asks you, instead of guessing.

## Step results

Each step ends with a result in one versioned shape (version 1): status (`done` or `blocked`, with the reason), a short summary, the checks the agent says it ran, roadmap additions and removals, notes for later steps, and questions for you. Jarvis reads it through one of two paths and records which one with the step:

- **Structured (JSON).** Claude and Codex steps ask the provider to end the turn with the result as schema-constrained JSON. Claude Code applies it through the Agent SDK's output format (`--json-schema`); a CLI that does not know the option refuses it before any model request, and the step continues on the text path. Codex applies it through `outputSchema` on the turn, from Codex 0.165.0, the version whose app-server protocol was checked; Jarvis reads the version from the app-server when it starts, and older or unknown versions use the text path. Requesting the JSON result changes no permission mode, sandbox or approval policy: the only tool it adds on Claude, the one that returns the result, reads and writes nothing.
- **Text.** Antigravity, and any step whose reply did not end with a JSON result, is read from its last `STEP RESULT: done` or `STEP RESULT: blocked - <reason>` line, with `ROADMAP+` and `ROADMAP-` lines and `NOTE+` lines anywhere in the reply.

A result neither path can read is **unreadable**: a JSON result that fails validation (another version, an unknown status, a field of the wrong type), a `STEP RESULT` line that says neither done nor blocked, or a reply with no result at all. Jarvis does not guess what such a step came to: nothing is verified, and you get the usual **Retry**, **Skip** or **Abort** decision, with the reason. A retry tells the agent why its result could not be read. A partial JSON result (version and status, other fields left out) is read as given, with the missing fields empty.

The agent's questions appear in the mission log and under **Questions from the agent** in the outcome report. The checks it lists are claims; the step's own verification is what Jarvis runs. Autopilot steps may also return `claims`, a list of approved validation assertion IDs, or `CLAIM+ A1` lines on the text path. These remain worker claims until the section's fresh read-only validator checks them. Older version 1 results without `claims` still load.

## The decision queue

Everything waiting for you appears together:

- in Telegram as a message with one button per allowed answer (only the paired account can answer);
- with `/decisions`, which resends every waiting decision;
- in the dialog's **Waiting for you** list;
- as text: `/decide <id> <option>`, for example `/decide 1a2b3c4d approve`.

| Decision | Options |
| --- | --- |
| Plan ready | Approve plan, Re-plan, Abort |
| Checkpoint | Continue, Abort |
| Step failed, blocked or its result unreadable | Retry, Skip, Abort |
| Interrupted by a restart | Retry, Skip, Abort (planning: Retry, Abort) |
| Budget or deadline reached | Extend budget (doubles the minutes), Abort |
| Final verification failed | Retry, Skip (finish anyway), Abort |
| Report delivery failed or uncertain | Retry, Discard |

Each decision has an ID. Answering an older decision after a newer one replaced it is refused.

## Control and budgets

~~~text
/mission list | show <name> | plan <name>
/mission approve <name> | abort <name> | remove <name>
/mission agent <name> codex        # later steps use Codex, briefed from the same capsule
/mission mode <name> ask|auto      # auto only within the phone ceiling
/mission verify <name> 2 -- npm test -- pagination   # or -- none
/mission deliver <name> telegram,email
~~~

Default budget: 120 minutes of agent and verification time and 30 minutes per step. At most three missions are open at once and ten are kept. Changing the provider keeps the objective, constraints and recorded results, because each step is briefed from the durable mission record rather than a provider session.

## Restarts and safety

- Restarting Jarvis during a step marks it **interrupted** and asks you. Nothing reruns automatically, because the step may already have changed files. Inspect the repository (and `/checkpoints`) before retrying.
- Revoking the repository's approval stops its missions.
- Verification commands run with the repository as working directory, `CI=1`, a time limit, and without `JARVIS_*` variables, so the Telegram token and SMTP credentials are not visible to them. Other environment variables are inherited, so treat an approved command like one you run yourself.
- Approvals requested by the agent during a step reach Telegram labelled with the mission and step.

## Usage limits and Telegram outages

A usage limit that refuses a turn does not fail the step or count as an attempt: the step returns to pending and the mission waits for the reported reset (20 minutes when the reset is unknown). Missions that belong to an [Autopilot](autopilot.md) continue on a fallback provider instead. While the phone remote is on, missions keep working through a temporary Telegram outage; decisions raised meanwhile are sent when it reconnects.

## Not yet included

Parallel steps, specialist roles, isolated worktrees, measured token budgets and automatic plan rewrites are future work. See the [roadmap](../product/roadmap.md).
