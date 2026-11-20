# Scheduled jobs and reports

Available from 0.12.0 in the desktop app, the VS Code extension and the self-hosted [server executor](server.md). A job (called a *routine* in the UI and in Telegram) runs a saved task in an approved repository on a schedule, records every run, and delivers its report to Telegram and/or verified email through a durable outbox.

Jobs run only on the host where they were created, while that host is running, awake and connected to Telegram. Use the server executor for work that should continue while your laptop is off.

## Create a job

From Telegram:

~~~text
/routine create standup weekdays@08:30 saycraft -- Summarize yesterday's commits and open CI failures. Make no changes.
/routine show standup
~~~

Or open **Routines** in the toolbar and choose **New routine**. The **Schedule** field previews the next three runs while you type, using the same parser as the host.

| Schedule | Meaning |
| --- | --- |
| `30m`, `1h`, `1d` | Elapsed interval from 1 minute to 30 days. Starts shortly after creation. |
| `daily 08:00` | Every day at 08:00 local time. |
| `weekdays 09:00`, `weekends 10:00` | Monday to Friday, or Saturday and Sunday. |
| `mon,thu 18:30`, `weekly fri 17:00` | Selected weekdays (short or full English names). |
| `monthly 1 09:00`, `monthly last 18:00` | A day of the month. Day 31 runs on the last day of shorter months. |
| `once 2026-12-01 09:00`, `once 07:30` | A single run within the next year; the job disables itself afterwards. |

In Telegram the schedule is one word, so join its parts with `@`: `daily@08:00`, `mon,thu@18:30`, `monthly@last@18:00`. Add a timezone as the last part: `daily@08:00@Africa/Cairo`. Change a schedule later with `/routine at standup weekdays 08:30 Europe/London`.

### Timezones and daylight saving

Calendar schedules store an explicit IANA timezone. Without one, Jarvis uses your default (`/routine tz Africa/Cairo`), or the host's zone when you have not set one. This matters on servers, which usually run in UTC.

- A local time that does not exist on a spring-forward day runs after the clock change, shifted by the gap (02:30 runs at 03:30).
- A local time that happens twice on a fall-back day runs once, at the first occurrence.
- Intervals are elapsed time and ignore the calendar: `1d` is not "every day at the same time". Use `daily 08:00` for that.

## Missed runs and catch-up

Jarvis checks every 15 seconds. A run more than three minutes late counts as missed, and the run history records why: Jarvis was not running, the host was asleep, Telegram was disconnected, or the single work slot was busy with another job or a mission step.

- `/routine catchup <name> once` (default): after an outage, run once and report how many slots were missed.
- `/routine catchup <name> skip`: record the miss and wait for the next slot.

Missed slots are never replayed in a burst. Only one job or mission step runs at a time; when several are due, manual **Run now** requests go first, then the most overdue job, so a frequent job cannot starve the others. Each run has a time limit (`/routine limit <name> <minutes>`, 1 to 240, default 30).

If Jarvis stops during a run, the run is recorded as interrupted, a report says so, and nothing reruns automatically.

## Reports that respect attention

- `/routine notify <name> always`: every result (default).
- `/routine notify <name> changes`: the job receives its previous report and is asked to reply `NO_CHANGES` when nothing meaningful changed. A result identical to the last delivered one (ignoring case and spacing) is also suppressed. Failures are always reported.
- `/routine notify <name> failures`: only failed, stopped or interrupted runs.
- `/routine quiet 22:00-07:00` (or `off`): reports produced during quiet hours wait until they end. Several waiting reports for the same destination arrive as one digest.
- `/agenda [hours]`: a dry run of what will happen next: scheduled runs, open missions and reports still waiting to be sent.

## Destinations and the delivery outbox

Each destination of each report is a separate outbox entry with its own status, so a failing email cannot block Telegram delivery.

| Status | Meaning |
| --- | --- |
| queued | Waiting for its next attempt. An offline destination or a re-paired phone waits without spending attempts. |
| sent | The destination accepted it. Email keeps the server's queue receipt. The report text is then deleted from storage. |
| failed | Definite refusals exhausted six attempts (backing off from 1 minute to 6 hours). |
| uncertain | The last attempt may have arrived (for example the connection dropped after the email body was sent). |

Jarvis never claims exactly-once delivery. An attempt with an uncertain result is retried, and the retry starts with "Possible duplicate". Failed and uncertain deliveries appear in `/decisions` and in the dialog's **Waiting for you** list with **Retry** and **Discard**. Delivered history is kept for 14 days and at most 200 entries; queued reports are never dropped silently.

Choose destinations with `/routine deliver <name> telegram,email` (or `email:me@example.com`), or with the **Send to** checkboxes in the dialog.

## Email setup

Email uses SMTP submission. Configure it in the host's private environment file, next to the Telegram token (see [server setup](server.md#configure-and-pair-once)):

~~~bash
JARVIS_SMTP_URL=smtps://reports%40example.com:app-password@smtp.example.com:465
# Required when the SMTP user is not itself an email address:
JARVIS_SMTP_FROM=reports@example.com
~~~

`smtps://` uses implicit TLS (port 465). `smtp://` (port 587) requires STARTTLS; Jarvis refuses to send credentials or reports unencrypted, except to a server on the same machine with `?tls=off`. Percent-encode `@` and other reserved characters in the user name and password. Restart the host after changing the file. For the desktop app, set the same variables in the environment that starts it.

Every recipient must be proven by its owner before reports can go there:

~~~text
/email add me@example.com      # mails a six-digit code (valid 15 minutes, five tries)
/email verify 123456
/email test me@example.com     # sends a sample report with the current agenda
/email                         # status and saved addresses
/email remove me@example.com
~~~

At most five addresses per owner. Messages are plain UTF-8 text marked `Auto-Submitted: auto-generated`.

## Ownership and safety

Jobs, preferences, addresses and reports belong to the paired Telegram account. Another account never sees or receives them. Revoking a repository stops its jobs. A job runs within the current phone permission ceiling even if it was saved with a higher mode, and it never receives Full access. Job prompts are not re-enhanced on each run.

## Upgrading from 0.11

Existing interval routines and any undelivered reports migrate automatically on first start. Their schedule, history and delivery behaviour are unchanged, apart from the new run history and the outbox.
