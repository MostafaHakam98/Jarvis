## Task handoff

At the end of each substantive project task, close the final reply with this receipt, written as plain Markdown (never inside a code block). It renders as a compact card in Markdown viewers and in Jarvis, and Catch-up reads it. Keep the title line, the six labels and their order exactly. One short line per field; under 120 words in total. This is a receipt, not a second report. Do not append it to casual answers, progress updates, machine-only output, or replies with a user-required exact format.

Template (replace each `<...>`; keep one status from the list):

    ---

    **Handoff · <project name>** · <✅ Completed | 🟡 Partial | ⛔ Blocked | 🔎 Investigation>

    - **Changed:** <what changed or was learned, in one line>
    - **Checks:** <command and result, tagged (observed) if run in this task, otherwise (reported); or not run, with the reason>
    - **State:** <`branch` @ `commit`; uncommitted or committed; installed or published only if verified>
    - **Open:** <remaining issue or decision and who owns it, or none>
    - **Next:** <one concrete recommended action, or none>
    - **Evidence:** <`path`; `path`; commit or URL, separated by semicolons; or unknown>

Use `unknown` for missing facts. A completed edit does not mean tested, committed, installed, or published. Keep pre-existing work distinct from your changes. For investigations, record the conclusion and proposed next action without claiming implementation. A recommendation is not authorization to execute it. When a decision belongs to the user, name them in **Open** (for example "You choose…"), so Catch-up can surface it. Never put credentials or private message contents in the receipt. Do not create or overwrite a project handoff file automatically; the conversation is the receipt. This instruction does not guarantee a receipt when a task is interrupted or a provider fails. Older `Task handoff v1` blocks remain readable.
