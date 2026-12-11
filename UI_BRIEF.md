# UI brief

Design for a reviewer opening the hosted demo for the first time. The landing explains the decision in plain language. The demo presents one primary action per stage and shows the rollout status alongside the decision that changed it.

## References

- Use Steel’s compact product layout, warm charcoal surfaces, and precise metadata as visual cues. [Steel collection on Refero](https://refero.design/search?site_id%5Bid%5D%5B%5D=1312)
- Borrow the information order from Steel’s session detail. Put identity and state first, show the evidence next, and make additional detail available on demand. [Steel session detail on Refero](https://refero.design/pages/d5743f90-df5e-4a80-8c54-9bd7f8c9f087) · [Steel’s session viewer guide](https://steel.dev/docs/observability/debug-a-failed-session)
- Use short, readable audit events with timestamps and inline details. [Steel dashboard and timeline on Refero](https://refero.design/pages/26201ede-59eb-45e4-aed2-23f23bda2dd3) · [Steel’s Agent Traces walkthrough](https://steel.dev/blog/agent-traces)

## Visual direction

- Use colors sampled from the Steel references after converting the screenshots’ embedded color profile to sRGB. The landing uses canvas `#0f0f0f`, dividers `#212121`, and muted text `#7d7d7b`. The demo uses canvas `#11110f`, surfaces `#191917` and `#222220`, dividers `#343432`, and muted text `#b2b3af`. Headings use `#eeeeec`. Yellow `#f5d903` marks the primary action and keyboard focus. Cyan `#2ec8ee` marks the landing’s error-rate icon. Status labels also use text and symbols to communicate their meaning.
- Use self-hosted Geist for display and body text, with Geist Mono for rollout IDs and timestamps. Use fine grid lines and compact metadata to align related values. [Steel typography reference](https://www.a1.gallery/website/steel)
- Keep the demo in a single centered column below four labeled steps. Pair values such as candidate and stable error rates in grid cells. Keep secondary rollout data and technical request details in expandable sections.

## Hosted entry

- Explain how the agent requests, the reviewer decides, and the agent applies the pause. **Start guided demo** reveals the access-code form and focuses it. Open the seeded Checkout rollout after sign-in. Place **Reset demo** in the top bar and confirm that it creates a new workspace for the current session.

## Rollouts

- After reviewer sign-in, open `checkout-r42`. Place **Checkout**, **Rolling out**, and **10% traffic** above Candidate `v42` and **CI Passed**. Billing is available under **Inspect Billing rollout**.
- Show **Candidate 5.2%** beside **Stable 0.4%** in one comparison with the seeded five-minute window. Keep the CI verdict separate from the observed error rates.
- Show **Run demo agent** on the initial Checkout view. After it finishes, replace the error comparison with the four agent outcomes and put **Review pause request** in the same action area.

## Approvals

- Open the selected request with the rollout ID, error evidence, and **Rolling out at 10% → Paused at 10%** preview. Use **Approve pause** as the primary action and **Deny** as a quieter button. Put the agent ID and request metadata under **Request details**.
- Show **Saving…** and prevent repeat submissions while Express handles the decision. After it confirms, keep the same request open and show **Approved · waiting for agent** beside **Rolling out · 10%**. Show **Applied** and **Paused · 10%** after the server confirms application.
- After approval, make **Run agent apply** the next action. Then guide the reviewer through **Retry agent apply** and **View audit log**. The step indicator also provides direct access to the log.
- Show failures beside the action. After a connection error, refresh the decision and offer **Retry** if the request is still pending. If the rollout changed, offer **View current rollout**. Preserve the selected request and last confirmed evidence.

## Audit Log

- Use one newest-first timeline. Give each event a timestamp with seconds and a plain-language row such as **Agent requested a pause for Checkout**. Expand only the details a reviewer might need, such as the request ID and reason.
- Keep **Requested**, **Approved**, and **Applied** as separate events. Label the Billing scope failure **Denied**, a reviewer denial **Rejected**, and a duplicate retry **Already applied**.

## Interaction and acceptance checks

- Refresh server data after a reviewer decision and periodically while the console is visible. Keep a manual **Refresh** and a **Last updated** time. Background updates preserve the selected request, scroll, and keyboard focus. If refresh fails, keep the last confirmed data visible with a stale-data message.
- Keep the landing visible while checking for a session and show an inline reconnect action if the check fails. Keep the screen steady during later refreshes. Use 150 ms transitions for controls and honor `prefers-reduced-motion`.
- Verify the review flow with a keyboard and visible focus. If the focused action disappears after a decision, focus the inline result and announce the change once. At 390 px, read the evidence, preview, and controls without horizontal scrolling. Check normal text against the 4.5:1 contrast target. [W3C contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
