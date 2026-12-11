# UI brief

Design for an on-call engineer checking a rollout on a laptop in a dim room. The first screen identifies the affected release, shows the evidence, and confirms whether the pause took effect.

## References

- Use Steel’s compact product layout, warm charcoal surfaces, and precise metadata as visual cues. [Steel collection on Refero](https://refero.design/search?site_id%5Bid%5D%5B%5D=1312)
- Borrow the information order from Steel’s session detail. Put identity and state first, show the evidence next, and make additional detail available on demand. [Steel session detail on Refero](https://refero.design/pages/d5743f90-df5e-4a80-8c54-9bd7f8c9f087) · [Steel’s session viewer guide](https://steel.dev/docs/observability/debug-a-failed-session)
- Use short, readable audit events with timestamps and inline details. [Steel dashboard and timeline on Refero](https://refero.design/pages/26201ede-59eb-45e4-aed2-23f23bda2dd3) · [Steel’s Agent Traces walkthrough](https://steel.dev/blog/agent-traces)

## Visual direction

- Use a restrained dark palette. Start with a warm graphite canvas `oklch(17% 0.009 75)`, raised surfaces `oklch(22% 0.012 75)`, and warm white text `oklch(95% 0.008 82)`. Use pale iris `oklch(80% 0.10 285)` for the primary action and focus indicator. Reserve amber, sage, and coral for meaningful status. Pair each color with a label.
- Use Inter with a system sans fallback, 26 px page titles and 14 px body text. Use a system mono face for rollout IDs and tabular numerals for percentages and times. Group related values with 8–12 px spacing and give sections 24–32 px of breathing room. Use thin dividers and small corner radii.
- Keep Rollouts, Approvals, and Audit Log in a consistent top bar. On desktop, use a slim list beside the selected detail. On narrow screens, stack the list, evidence, change preview, and actions in reading order.

## Hosted entry

- Use a single sign-in screen for the demo access code. Open the seeded Checkout rollout immediately after sign-in. Put **Reset demo** in the top bar as a quiet secondary action and explain that it starts this session’s run over before confirming.

## Rollouts

- After reviewer sign-in, open `checkout-r42`. Place **Checkout**, **Rolling out**, and **10% traffic** together above Candidate `v42` and **CI Passed**. Billing stays in the same service list for the reviewer.
- Show **Candidate 5.2%** beside **Stable 0.4%** in one comparison with the seeded five-minute window. Keep the CI verdict separate from the observed error rates.
- Show **Run demo agent** on the initial Checkout view. Show the outcomes in order as they come back and leave the denied Billing check visible beside the successful Checkout steps.
- Put a short latest-request summary beside the evidence and link **Review pause request** directly to that request in Approvals.

## Approvals

- Open the selected request in place. Keep its agent, exact rollout ID, attached evidence, and **Rolling out at 10% → Paused at 10%** preview visible with the actions. Use **Approve pause** as the single primary action and **Deny** as a secondary button.
- Show **Saving…** and prevent repeat submissions while Express handles the decision. After it confirms, keep the same request open and show **Approved · waiting for agent** beside **Rolling out · 10%**. Show **Applied** and **Paused · 10%** after the server confirms application.
- After approval, make **Run agent apply** the next primary action. Once applied, offer **View audit log** and a secondary **Retry agent apply** button for demonstrating the refusal. Use the request’s current state to choose which action to show.
- Show failures beside the action. After a connection error, refresh the decision and offer **Retry** if the request is still pending. If the rollout changed, offer **View current rollout**. Preserve the selected request and last confirmed evidence.

## Audit Log

- Use one newest-first timeline. Give each event a timestamp with seconds and a plain-language row such as **Agent requested a pause for Checkout**. Expand only the details a reviewer might need, such as the request ID and reason.
- Keep **Requested**, **Approved**, and **Applied** as separate events. Label the Billing scope failure **Denied**, a reviewer denial **Rejected**, and a duplicate retry **Already applied**.

## Interaction and acceptance checks

- Refresh server data after a reviewer decision and periodically while the console is visible. Keep a manual **Refresh** and a **Last updated** time. Background updates preserve the selected request, scroll, and keyboard focus. If refresh fails, keep the last confirmed data visible with a stale-data message.
- Show a skeleton that matches the layout on first load and **No pending requests** when the queue is empty. Keep the screen steady during later refreshes. Use short 120–160 ms transitions for selection and feedback, and honor `prefers-reduced-motion`.
- Verify the review flow with a keyboard and visible focus. If the focused action disappears after a decision, focus the inline result and announce the change once. At 390 px, read the evidence, preview, and controls without horizontal scrolling. Check normal text against the 4.5:1 contrast target. [W3C contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
