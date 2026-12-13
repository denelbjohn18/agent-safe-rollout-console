# App flow

An operations console for a simulated rollout. A scripted agent can inspect Checkout, record evidence, and request a pause. A reviewer decides whether the agent may apply that exact change.

## Demo setup

- Checkout rollout `checkout-r42` is rolling out candidate `v42` at 10% traffic. CI passed.
- The simulated five-minute sample starts at 1,000 requests and a 0.4% error rate for both versions. The stable error rate is fixed at 0.4%.
- Billing is a separate service. The demo agent has Checkout access.

## Main flow

1. Open the hosted URL. The home page explains what the agent does, how to try the demo, and where the numbers would come from in a real release. Select **Try the demo** and enter the access code to open Checkout. The logo returns home, and **Continue Agent Demo** reopens the screen or request you left.
2. Set the share of requests on the new version to 25% and move the simulated error rate from 0.4% to 5.2% with 1,000 requests. The preview changes from **Keep updating** to **Ask to pause** at 2.4%. At 500 requests it says **Wait for more requests**. Return to 1,000 and click **Run demo agent**. The agent checks its access, reads Checkout, and saves the sample. The request is **Waiting for review**.
3. From Checkout, **Review pause request** opens the exact request. The reviewer sees the saved error rates, request count, and what would change if the update paused at 25%. Agent and request IDs are in **Request details**.
4. Select **Approve pause**. The update keeps going until the agent uses the approval.
5. Click **Run agent to pause**. Checkout changes to **Paused · 25% on the new version** and the same share of requests stays on that version.
6. Click **Try pausing again**. The server returns **409 Already applied** and leaves Checkout paused at the same share. Choose **View history** to see the request, decision, pause, and retry.
7. **Reset demo** opens a fresh seeded workspace for this session. Other reviewers keep their own runs.

## Other outcomes

- With fewer than 1,000 requests, the agent recommends collecting more data. With enough requests and an error rate below 2.4%, it recommends continuing. Running either evaluation saves its sample and leaves the approval queue empty on a fresh workspace.
- A reviewer can select **Decline** on a pending request. History records **Declined** and the update continues.
- A missing or expired approval, a changed rollout since approval, or a mismatch in agent, target, or action blocks the pause. The rollout keeps its current state and the log records the reason.
- An agent credential can request and apply an approved pause. Only a reviewer credential can approve or deny a request.

## What to verify

- The interface distinguishes request status from rollout status. Approval and application appear as separate events with their own timestamps.
- The selected request stays open from approval through application. A stale view keeps its last confirmed state visible and offers **Refresh**.
- The successful action changes the rollout status once and preserves the traffic share saved with the request. The server refuses repeated Apply calls and approval attempts using the agent credential.
- A private browser window starts an independent run. Resetting either run leaves the other intact.

See [UI_BRIEF.md](UI_BRIEF.md) for Steel references, interaction states, and layout details.
