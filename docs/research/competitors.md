# Competitor patterns and Jarvis decisions

Research date: 19 November 2026. These are observations from official documentation, not paid-account benchmarks, performance comparisons or commitments to reproduce whole products. The implementation decisions below are our inferences. Recheck service policies before integration.

| Product / primary evidence | Observed pattern | Decision for Jarvis |
| --- | --- | --- |
| [OpenClaw automations](https://docs.openclaw.ai/automation/cron-jobs/how-it-works) and [delivery](https://docs.openclaw.ai/automation/cron-jobs/delivery) | Persistent jobs/runs in a running gateway; separate execution and destination routing. | Reuse the executor; introduce durable run records and per-destination delivery status. A scheduler cannot fire while its host is stopped. |
| [OpenClaw memory](https://docs.openclaw.ai/concepts/memory) | Inspectable file-backed memory, daily notes and explicit import paths for coding-assistant memory. | Offer a curated vault and small provider-neutral continuity packs; retain provenance, scope and user deletion. Do not automatically ingest all transcripts. |
| [n8n Schedule Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.scheduletrigger) and [error handling](https://docs.n8n.io/build/flow-logic/handle-errors-gracefully.md) | Timezone-aware schedules and inspectable failure workflows. | Add calendar schedules with previews and run/delivery failures that remain visible. Consider n8n as an optional integration for existing workflows rather than reproducing its connector catalog. |
| [Cursor Cloud Agent capabilities](https://cursor.com/docs/cloud-agent/capabilities) | Remote execution environments, verification artifacts and dashboard events. | Grow mission control around verified outcomes and artifact references. The present Jarvis executor is a self-hosted worker, not a managed isolated VM service. |
| [LangGraph persistence](https://docs.langchain.com/oss/javascript/langgraph/persistence) | Checkpoints and longer-term stores serve different continuity needs. | Keep execution recovery separate from personal memory. Durable intent does not establish whether an external side effect completed. No framework migration is required for the current recovery slice. |
| [Anthropic context engineering](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) | Selective retrieval, compaction and structured notes help manage finite context. | Budget context per task, preview handoff packs and evaluate quality alongside total tokens. Prompt optimization alone is insufficient evidence of savings. |

Useful product opportunities from this comparison: a daily outcome digest, a single decision inbox, replay-safe mission steps, job delivery receipts, reviewable memory promotion and provider-switch context previews. These are proposed Jarvis features, not claims that competitors implement exactly this combination.

## WhatsApp feasibility

The current [WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy) requires permission to contact recipients, respects opt-out, and uses approved templates for business-initiated messages and replies outside the 24-hour customer-service window. This affects scheduled reports as well as interactive chat.

The indexed official [Business Solution Terms](https://www.whatsapp.com/legal/business-solution-terms/) restrict primary general-purpose AI-provider use and describe territorial exceptions. Direct navigation during this review redirected to a Facebook login/block page, so the complete current account-applicable agreement could not be independently inspected. A [third-party agents agreement](https://www.whatsapp.com/legal/third-party-agents-terms) also exists; its existence alone does not establish developer eligibility for Jarvis.

**Decision:** research and account/region eligibility precede the adapter. Do not assume that being a personal assistant, or supporting coding, makes Jarvis eligible. Verify the supported access path, account terms, webhook requirements, templates and costs before design is finalized. Preserve Telegram and future email as independent delivery paths. No WhatsApp account or messages were created in this work.

## Current uncertainties

Provider APIs and CLI capabilities evolve; authenticated Gemini requests, real MCP OAuth and inline quality/latency still need account evidence. Actual server reliability, phone acceptance and Windows behavior cannot be established by competitor documentation. The strongest local priority evidence remains the confirmed loss of ordinary queues on restart; the broader demand ranking is a product hypothesis to validate through usage.
