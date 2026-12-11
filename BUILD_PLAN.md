# Build plan

**Status: deployed.** The browser walkthrough passed locally and on the [Vercel demo](https://agent-safe-rollout-console.vercel.app) with MongoDB Atlas. The GitHub source is public.

Use this chat to record scope decisions, coordinate milestones, and surface blockers. After review, the coordinator can delegate independent work, check the combined changes, and report what passed before moving on. Use one writer per file and keep each milestone small enough to review on its own.

## Implementation order

| Milestone | Build | Done when |
| --- | --- | --- |
| First milestone | Check Code0 sign-in and report any blocker. Seed the demo and add scoped rollout reads. | The starter runs locally. The script can read Checkout, Billing gets `403`, and MongoDB stores both outcomes. |
| Day 1 | Add observations and pause requests. | Evidence belongs to the exact rollout. An agent attempt to overwrite CI fields is rejected. A request creates `Requested` while the rollout stays active. |
| Day 2 | Add reviewer sign-in, isolated workspaces, approval, and apply. Wire the demo buttons into the three UI tabs. | Only the reviewer can approve. Applying pauses the rollout at 10%. Expired, stale, and mismatched grants fail. Concurrent retries produce one state change and one `Applied` event. |
| Day 3 | Deploy the demo and run it in a fresh browser. Finish the README, screenshot or short recording, and public GitHub handoff. | The hosted walkthrough runs entirely with buttons. Two sign-ins have independent state, and reset only affects the active run. The README includes the demo URL, features, stack, architecture, local setup and run steps, tests, limitations, and 3–5 real Code0 activities. Share the repo within 72 hours of receiving the assessment email and provide the demo access code separately. |

If time gets tight, keep the core flow, permission tests, and recording. Leave log filters, per-tool rate limits, and a live MCP adapter for later.

The public repo is [agent-safe-rollout-console](https://github.com/denelbjohn18/agent-safe-rollout-console). Use Vercel with MongoDB Atlas for the hosted walkthrough. Test the production link in a fresh browser and again after an idle period. [Deployment setup](DEPLOYMENT.md)

## Code0 during the build

In VS Code, sign in to Code0, add the repo, and choose **Codex** in the Code0 Chat header. Start each activity in that panel. Keep a short record in the README as you verify the work. [Code0 Marketplace guide](https://marketplace.visualstudio.com/items?itemName=frigga.code0)

| Activity | Ask Code0 | Verify independently |
| --- | --- | --- |
| First milestone | In Planned mode, trace the starter and propose where Express should check agent scope. | Inspect the route and database entry points. Run the allowed Checkout and denied Billing cases. |
| Observations | Help wire an observation to a rollout and test an attempt to set CI fields with the agent token. | Run the tests and confirm the observation saves while the CI verdict stays the same. |
| Approval | Review the one-time grant and help test expiry, stale revisions, and simultaneous calls to apply. | Run the integration tests against MongoDB. Verify the final state and one `Applied` audit event. |
| UI and final check | Trace the browser’s demo buttons through Express, the scoped tool dispatcher, and the audit log. Investigate any real discrepancy. | Replay the hosted demo and check that `Requested`, `Approved`, and `Applied` have their own timestamps. |

For each completed activity, record the task, what Code0 contributed, what you checked yourself, and what happened.
