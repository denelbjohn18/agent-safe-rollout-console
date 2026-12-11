# App flow

An operations console for a simulated rollout. A scripted agent can inspect Checkout, record evidence, and request a pause. A reviewer decides whether the agent may apply that exact change.

## Demo setup

- Checkout rollout `checkout-r42` is rolling out candidate `v42` at 10% traffic. CI passed.
- In the seeded five-minute window, the candidate error rate was 5.2% and the stable error rate was 0.4%.
- Billing is a separate service. The demo agent has Checkout access.

## Main flow

1. Open the hosted URL. The landing shows how the agent, reviewer, and rollout fit together. Select **Start guided demo** and enter the access code. The server creates a workspace for this reviewer session, seeds it, and opens Checkout. A reload resumes that workspace.
2. Click **Run demo agent**. The server-run agent gets denied on Billing, reads Checkout, attaches its observation, and requests a pause for `checkout-r42`. The request is **Pending**, Audit Log records **Requested**, and Checkout stays **Rolling out · 10%**.
3. From Checkout, **Review pause request** opens the exact request. The reviewer sees the target, the observed errors, and the preview from **Rolling out · 10%** to **Paused · 10%**. Agent and request IDs are available in **Request details**.
4. The reviewer selects **Approve pause**. On server confirmation, the same request shows **Approved · waiting for agent** and Checkout stays **Rolling out · 10%**.
5. Click **Run agent apply**. The same agent calls Apply with the rollout and request IDs. The selected request updates in place to **Applied** and **Paused · 10%** after server confirmation. Audit Log shows the separate Requested, Approved, and Applied timestamps.
6. Click **Retry agent apply**. The server returns **409 Already applied**, logs the duplicate outcome, and leaves Checkout paused at 10%. Choose **View audit log** to inspect the recorded events.
7. **Reset demo** opens a fresh seeded workspace for this session. Other reviewers keep their own runs.

## Other outcomes

- A reviewer can select **Deny** on a pending request. The log records **Rejected** and the rollout keeps its current state.
- A missing or expired approval, a changed rollout since approval, or a mismatch in agent, target, or action blocks the pause. The rollout keeps its current state and the log records the reason.
- An agent credential can request and apply an approved pause. Only a reviewer credential can approve or deny a request.

## What to verify

- The interface distinguishes request status from rollout status. Approval and application appear as separate events with their own timestamps.
- The selected request stays open from approval through application. A stale view keeps its last confirmed state visible and offers **Refresh**.
- The successful action changes the rollout status once and preserves its 10% traffic share. The server refuses repeated Apply calls and approval attempts using the agent credential.
- A private browser window starts an independent run. Resetting either run leaves the other intact.

See [UI_BRIEF.md](UI_BRIEF.md) for Steel references, interaction states, and layout details.
