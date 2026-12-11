# Agent-Safe Rollout Console

A 72-hour MERN internship demo for an on-call engineer. When errors rise during a partial production rollout, the engineer needs to identify the affected release, see the evidence behind an agent’s pause request, and confirm whether the pause took effect. The demo simulates that decision for one release.

## Problem and evidence

- A release engineer reported that Slack made current release status and approval history hard to track. [r/devops discussion](https://www.reddit.com/r/devops/comments/1klemqp/looking_for_a_release_workflow_tool_with_manual/)
- A GitHub Community post describes confusion between when a deployment was queued and when it was applied. The console records those events separately. [GitHub Community discussion](https://github.com/orgs/community/discussions/207117)
- Railway’s incident write-up describes an agent accessing an account-wide token. The demo gives its agent Checkout access and enforces that scope on the server. [Railway incident write-up](https://blog.railway.com/p/your-ai-wants-to-nuke-your-database)
- Datadog’s remediation documentation provides a product example of governed actions and verification after execution. [Datadog Bits AI Remediation](https://docs.datadoghq.com/bits_ai/bits_remediation/)

## Two-minute demo

1. Open the hosted link and sign in with a demo access code. The console opens a fresh workspace on Checkout rollout `checkout-r42`. Candidate `v42` receives 10% of traffic and has passed CI. A five-minute sample shows a 5.2% error rate for the candidate and 0.4% for the stable version.
2. Click **Run demo agent**. The server-run scenario gets denied on Billing, reads Checkout, attaches the error comparison, and requests a pause.
3. Inspect the evidence and click **Approve pause**. The console shows **Approved · waiting for agent**.
4. Click **Run agent apply**. The simulated rollout pauses at 10%. Click **Retry agent apply** to see the refusal, then open Audit Log for the separate request, approval, and application timestamps.

## Build in three slices

1. **Read the rollout.** Show seeded CI results, traffic percentage, and health measurements in React. Store the run and evidence in MongoDB and serve them through Express on Node.js.
2. **Request and approve.** Restrict the scripted agent to Checkout. Require a reviewer’s approval for the exact run and action before the agent can apply a pause.
3. **Apply and verify.** Consume the approval once, keep traffic at 10%, and record the outcome. Show the persisted event history after reload.

## Acceptance checks

- CI alone owns its pass/fail result. Seeded fixtures supply CI and telemetry data, and the pause mutates the demo rollout record.
- A request before approval leaves the rollout running. Approval for another run or action cannot authorize it. Billing remains outside the agent’s scope.
- Applying the approved request produces one pause and one application event, including when retries arrive together. A later replay is refused.
- After reload, the reviewer can see the same evidence and distinct request, approval, and application timestamps.
- A reviewer can complete and reset the full scenario in the browser. Each reviewer session gets its own seeded workspace and event history.
