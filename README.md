# Agent-Safe Rollout Console

A React/Vite, Express, and MongoDB rollout console. A credential scoped to Checkout can read its rollout, save evidence, request a pause, and apply a reviewer's five-minute approval once. Reviewer sign-ins create isolated workspaces. Applying pauses Checkout at its existing traffic percentage. Billing is outside the agent's scope. The approved roadmap is in `BUILD_PLAN.md`, `TECH_SPEC.md`, and `PRD.md`.

Open the [hosted demo](https://agent-safe-rollout-console.vercel.app) and enter the reviewer access code provided separately. The walkthrough runs in the browser. Vercel hosts the app, and MongoDB Atlas stores the demo state.

## Run locally

Use the pinned Node.js 22.23.1 (or a compatible version at least 22.12) and Docker with Compose.

For a new checkout, copy `.env.example` to `.env` and set `AGENT_TOKEN` to a locally generated secret (for example, generate one with `openssl rand -hex 32`). Preserve an existing `.env`. The local setup in this workspace already has a generated token in that ignored file. Keep it out of React and Git. `AGENT_WORKSPACE_ID` binds that credential to one workspace; restart the API after changing these settings.

Also set separate `DEMO_ACCESS_CODE` and `SESSION_SECRET` values for reviewer sign-in and cookie signing. The local `.env` now contains generated values for both. `APP_ORIGIN` must exactly match the browser's origin: use `http://127.0.0.1:5173` for Vite or `http://127.0.0.1:3001` for `npm start`. Reviewer POSTs require that exact `Origin` header. Restart the API after changing these values. Secrets stay in the ignored `.env`, never the frontend.

```sh
npm ci
docker compose up -d --wait
npm run seed
npm run dev
```

Open [the app](http://127.0.0.1:5173). Vite forwards `/api` requests to Express on port 3001. The local MongoDB container listens on port 27018. To use another MongoDB instance, put `MONGODB_URI` in a local `.env` file with the desired database in the connection string.

The seed inserts one `workspaces` document with ID `local-demo`. Checkout `checkout-r42` is rolling candidate `v42` at 10%, with CI passed and five-minute error rates of 5.2% candidate versus 0.4% stable. Billing `billing-r17` is a distinct rollout. The seed uses `$setOnInsert`: rerunning it preserves rollout state and audit history. Set `AGENT_WORKSPACE_ID` in `.env` to seed a different workspace. Workspaces have a 24-hour expiry; reseeding does not extend it.

Run the live acceptance check from another terminal while the API is running:

```sh
npm run check:local
```

It reads `.env`, calls HTTP, then independently checks the MongoDB audit records and unchanged rollout data. Each successful check appends two events and preserves earlier events. Use it without concurrent agent calls. `API_URL` optionally selects a different local API origin.

Run `npm run build` and, after stopping the dev server, `npm start` to serve the built frontend and API together on port 3001. When you finish developing, `docker compose stop` stops MongoDB and keeps its data.

For the Vercel host and Atlas connection, see [deployment setup](DEPLOYMENT.md). The local production entry point accepts `PORT` and supports `BIND_HOST` for isolated loopback checks.

## Browser walkthrough

Select **Try the demo** to reveal the sign-in form. Use the reviewer code provided with the hosted demo, or use `DEMO_ACCESS_CODE` from your `.env` for the [local console](http://127.0.0.1:5173). The app clears the access code after sign-in and uses an `HttpOnly` reviewer cookie.

1. In **Checkout**, the new version starts at 10% of requests and a 0.4% error rate. Raise errors to 5.2% with 1,000 requests to preview **Ask to pause**. At 500 requests, the preview says **Wait for more requests**. **Run demo agent** checks access to Billing, reads Checkout, and saves the sample. It requests a pause when the demo has at least 1,000 requests and at least 2.4% errors.
2. In **Review**, check the saved numbers and what the pause would change. Choose **Approve pause** to allow the agent to pause the update or **Decline** to let it continue.
3. In **Pause**, select **Run agent to pause** to keep the new version at the percentage shown on the request. **Try pausing again** shows that the approval has already been used.
4. In **History**, open the events for the request, decision, pause, and retry. Each event shows its time and details.
5. Use the logo to go home and **Continue Agent Demo** to return to the same screen or request. **Reset demo** starts a fresh run for the current session. Other reviewers keep their own runs.

The UI refreshes every 15 seconds while visible and after actions, with a manual Refresh and last-updated time. Failed reads preserve the last confirmed data and selection; mutation controls stay disabled until the workspace is refreshed. Keyboard focus and an inline result announce completed decisions. The layout stacks at narrow widths and honors reduced motion.

## Scoped read

`POST /api/agent/tools` requires `Authorization: Bearer <AGENT_TOKEN>` and `Content-Type: application/json`. Its exact body is:

```json
{"tool":"get_rollout","service":"Checkout","rolloutId":"checkout-r42"}
```

Checkout returns `200` with `{ "requestId": "…", "rollout": { ... } }`. Change the service to `Billing` and rollout ID to `billing-r17` to receive `403` with `{ "requestId": "…", "error": "Target not allowed" }` and no rollout data. A Billing ID labeled as Checkout also returns the same denial.

Express authenticates before parsing input or accessing MongoDB, then checks the fixed `demo-agent` identity's tool/service scope. Caller-supplied identity, workspace, permissions, extra keys, malformed JSON, and non-string IDs are rejected. The JSON limit is 8 KiB; tool/service/ID values contain 1–128 ASCII letters, digits, underscores or hyphens and start with a letter or digit. Invalid credentials return `401`, invalid input `400`, and disallowed tools or targets `403`.

The MongoDB query pairs service and rollout ID in `$elemMatch` and projects only that element from the credential's unexpired workspace. Direct Billing requests never issue a rollout query. Both normal outcomes await an acknowledged `$push` audit write; read/write failure or a workspace that cannot accept the event returns `503` without rollout data. Successful reads recheck workspace expiry when appending their event. Audit events contain only request ID, server time, actor, tool, validated target, outcome, and reason.

## Observations and pause requests

The observation milestone uses the same endpoint, credential, and Checkout scope. Its exact inputs are:

```json
{"tool":"add_observation","service":"Checkout","rolloutId":"checkout-r42","note":"Candidate errors are elevated in the five-minute sample."}
```

```json
{"tool":"request_pause","service":"Checkout","rolloutId":"checkout-r42","observationId":"<saved observation id>"}
```

`add_observation` accepts a nonblank note of at most 2,000 JavaScript UTF-16 code units and stores its trimmed value. Express copies the requested rollout's candidate/stable versions, traffic percentage, and metrics into the evidence snapshot and records its revision and the authenticated agent. Client-supplied CI, metrics, evidence, identity, workspace, revision, or status fields return `400` before database access.

`request_pause` requires a saved observation for the same workspace, agent, rollout, and current revision, and a rollout still in `rolling` state. It creates a `pending` pause request; it does not change the rollout. Success returns `200` with `{requestId, observation}` or `{requestId, pauseRequest}`. The pause request ID is also the `Requested` audit event's request ID.

Each new record and its `Observed` or `Requested` event share one atomic workspace append guarded by expiry and rollout revision. Invalid observation or rollout-state conflicts return `409` with a sanitized `Denied` event; out-of-scope or expired targets return `403`. Persistence failures return `503` without a success payload. Notes and evidence stay out of the audit log. These calls are not deduplicated: each accepted retry creates another record, and multiple pending requests are allowed.

After starting the API, `npm run check:observations` checks the real HTTP/MongoDB path: a rejected CI overwrite changes nothing, then one observation, one pending request, and two audit events persist while Checkout remains rolling at 10% with CI passed. It preserves existing data and should run without concurrent agent calls.

## Reviewer approval and agent apply

Reviewer routes use a signed, opaque `rollout_session` cookie, distinct from the agent bearer token. The cookie is `HttpOnly`, `SameSite=Strict`, restricted to `/api/reviewer`, and `Secure` when `APP_ORIGIN` is HTTPS. Sessions and their assigned workspaces expire after 24 hours. Missing or invalid sessions return `401`; a mismatched or missing write origin returns `403`. Five failed sign-ins from one client block further attempts for 15 minutes; this local throttle is held in memory.

| Route | Exact input / result |
| --- | --- |
| `POST /api/reviewer/sign-in` | `{accessCode}` creates a fresh workspace and sets the cookie; returns `{workspace}`. |
| `GET /api/reviewer/workspace` | Returns `{workspace}` for the session, including evidence, requests, and audit history. |
| `POST /api/reviewer/demo/run` | `{candidateErrorRate,requestCount,trafficPercent}` runs the Billing scope check and Checkout read, saves the simulated sample and recommendation, and requests a pause when the sample meets the demo rule. Returns `{results}`. Omitting `trafficPercent` uses the current share. The original `{}` input runs the seeded pause scenario for existing API callers. |
| `POST /api/reviewer/requests/:requestId/decision` | `{decision:"approve"\|"reject",rolloutRevision}` decides a pending request; returns `{requestId,pauseRequest}`. |
| `POST /api/reviewer/demo/apply` | `{requestId}` runs the Checkout agent's apply call in the session's workspace. |
| `POST /api/reviewer/reset` | `{}` creates a fresh workspace and rotates the cookie; returns `{workspace}`. Earlier data remains stored, and the old cookie stops authorizing access. |

The demo routes execute as `demo-agent` through the same dispatcher as the bearer API. They resolve the workspace from the reviewer session and never expose the agent token or accept caller-supplied identities/workspaces. The simulator stores its sample in the observation, which the reviewer sees on the linked request. The rollout retains its seeded metrics. A bearer token alone cannot approve or reject. Two sign-ins have independent state; resetting one does not change the other.

Approval checks the pending request, the revision the reviewer saw, and the current rolling Checkout rollout. One MongoDB write records the reviewer and decision time, marks the request approved, creates a five-minute grant bound to the requesting agent, pause action, rollout, and revision, and appends `Approved`. Rejection records `Rejected` and leaves the rollout unchanged. Conflicting decisions return `409` after a `Denied` audit append.

The agent's exact apply input is:

```json
{"tool":"apply_pause","service":"Checkout","rolloutId":"checkout-r42","requestId":"<approved pause request id>"}
```

One conditional MongoDB update consumes the grant, marks the request applied, sets the rollout to `paused`, advances its revision once, and appends `Applied`. It preserves traffic, CI, metrics, observations, and unrelated requests. Success returns `200` with `{requestId,rollout,pauseRequest}`. The approval and application audit IDs refer to the original pause request, with separate server timestamps. Missing, expired, stale, or mismatched grants return `409` without applying. Replays and concurrent losing calls return `409 Already applied` and append that outcome; uncertain persistence returns `503` without a success payload.

Run `npm run check:approval` against the local API to verify the full path through HTTP and MongoDB. It creates two reviewer sessions, approves one request, races six apply calls, and checks one state change and one `Applied` event. It also verifies agent approval denial, cookie rotation, and isolation after reset. The check preserves the configured agent workspace and previous data; its three new fixture workspaces remain stored with 24-hour expiry timestamps.

## Automated checks

```sh
npm test
RUN_MONGO_TESTS=1 node --env-file-if-exists=.env --test server/agent-tools.mongo.test.js server/observations.mongo.test.js server/approval.mongo.test.js
npm run build
npm run check:production
npx playwright install chromium
# Keep npm run dev running in another terminal; this uses the local .env.
npm run test:browser
```

`npm test` runs HTTP and dispatcher tests and intentionally skips the opt-in MongoDB suites. The explicit MongoDB command fails if the database is unavailable. Each suite creates and cleans up only its uniquely named temporary database, never the application database. Coverage includes actual query projections/replies, evidence for distinct Checkout rollouts, atomic record/audit writes, CI overwrite rejection, Billing isolation, fabricated/foreign/stale observations, expiry and revision races, delayed/failed writes, concurrent append preservation, signed sessions, origin checks, reset isolation, invalid grants, competing decisions, and simultaneous apply retries.

The Playwright tests run actual Chromium against the local app. They cover simulated previews, saved evidence, the approval lifecycle and audit results, reload, two browser contexts and reset isolation, keyboard use at 390 px, and failed-refresh recovery. They also check that the simulation controls and Run demo agent button fit on 1280×600 at sign-in and 1280×720 after reset. Tests create fresh reviewer workspaces and preserve old data. Screenshots go to ignored `test-results/`.

## Code0 activity record — December 11, 2026

Code0 2.3.0 is installed in VS Code. Its panel was visibly signed in and opened on the `frigga` workspace. The signed-in Codex CLI was verified separately. The first activity was started in Code0 Chat with **Codex** selected and **Planned** mode enabled:

> Read BUILD_PLAN.md and TECH_SPEC.md. Trace the starter’s Express-to-MongoDB path and propose the smallest get_rollout implementation that checks the agent credential and Checkout scope before reading the rollout, refuses a Billing read with 403, and records both outcomes in MongoDB. Name the files you would change and the tests you would run.

Code0 traced the database handle from `server/index.js` into `createApp`, reused the workspace fixture and `auditEvents` array in its proposal, and produced a scoped-read plan at `~/.code0/plans/scoped-get-rollout.md`. It proposed checking credentials and service scope before rollout access, matching service and ID in one MongoDB `$elemMatch`, projecting only that rollout, and awaiting audit persistence before responding. Its Security Reviewer and Test Writer reviews added explicit acknowledgement, expiry-race, and actual MongoDB reply checks. Its contribution was planning and review; it did not implement repository code or run acceptance tests.

Denel independently reviewed the plan and replied **“Reviewed — implement the plan”** before scoped-read edits began. Codex then implemented the route, seed, scripts, and tests with one writer per file. Denel's review confirms the plan; no independent runtime verification by Denel is claimed.

Codex verification passed: nine HTTP tests; all four real-MongoDB integration cases; `npm run check:local` against the running API; Vite build; and diff checks. Express and Vite-proxied health returned `database: connected`. Direct `mongosh` inspection confirmed the live Billing Denied and Checkout Allowed events alongside the unchanged fixtures. A second seed preserved the workspace. All five approved planning documents remained unchanged, and nothing was published to GitHub.

### Observations activity

A second activity started in Code0 Chat with Codex and Planned mode. Code0 read the approved plans and current server, consulted its Security Reviewer and Test Writer, and saved `~/.code0/plans/checkout-observations-pause-requests.md`. Its contribution was the implementation contract: exact per-tool inputs, server-copied evidence, observation ownership/revision checks, atomic record-plus-audit appends, and scoped conflict classification. Code0 did not edit the production route or run the acceptance checks for this activity.

The activity initially used Sol 6.2 at Medium. Work stopped before implementation when Denel requested Ultra. Denel then confirmed Sol 6.2 / Ultra was selected and instructed implementation to continue. Computer use became unavailable, so Codex implemented the saved plan through the workspace CLI. The final Code0 setting is user-confirmed, not independently observed by Codex. Denel's explicit independent plan review above applies to the first scoped-read activity; no separate Day 1 plan inspection or runtime verification by Denel is claimed.

Codex independently reviewed the route and ran the completed checks: 20 HTTP tests passed; both opt-in MongoDB suites passed all 15 integration cases (17 tests including their parent containers); both live acceptance scripts passed; and the Vite build passed. MongoDB command monitoring verified the new tools' exact scoped queries, projections, and returned documents. Coverage includes CI overwrite rejection, distinct rollout evidence, wrong/stale observations, expiry and state/revision conflicts, uncertain writes, concurrent appends, and repeated pending requests.

Direct `mongosh` inspection of the local demo confirmed one saved observation, its pending pause request, and separate `Observed` and `Requested` events. Checkout remained `rolling`, at 10%, revision 1, with CI passed; Billing and prior history remained intact. The five approved planning files were preserved. All work remains local.

### Approval/apply activity

A new Code0 Planned chat was started in VS Code with **Codex · GPT-6.2-Sol · Ultra** visibly verified. Code0 reviewed the current uncommitted implementation with its PR Reviewer and Security Reviewer and saved `~/.code0/plans/approval-apply.md`. Code0 performed static review only; Codex owned repository edits and test execution. macOS accessibility controls were used after access became available, and VS Code control was relinquished after the review.

The review investigated delayed expiry and identified a queued sign-in body bypass of the failure throttle. Codex reproduced both through actual HTTP/MongoDB behavior before fixing them. Apply now pins the saved grant expiry and checks both grant and workspace deadlines against MongoDB's `$$NOW` when executing the write. Sign-in rechecks the throttle after JSON parsing, before comparing the access code. Code0 reread these changes and closed both findings by static review; it did not claim to have executed the tests.

The follow-up execution results were sent by Codex through Code0's user-input box. The report's wording “Denel reports” refers to that automated handoff, not to personal testing or verification by Denel.

Final backend verification passed: 39 unit/HTTP tests; all three opt-in MongoDB suites, with 40 passing test nodes including parent containers; all three live acceptance scripts; Vite build; and diff checks. The approval suite includes delayed grant/workspace expiry, an eight-call apply race, and competing approve/reject decisions. The live approval check independently verified one `Applied` event across six competing calls, Checkout paused at 10% and revision 2 with CI passed, separate persisted `Requested`/`Approved`/`Applied` times, and reset/session isolation. No independent runtime verification by Denel is claimed.

Reset revokes the old cookie for subsequent requests. A request authenticated before reset can finish against its captured old workspace; it cannot modify the fresh workspace or another reviewer's workspace. This limitation was reviewed and is retained for the local demo. All five approved planning files remain unchanged, and nothing has been published or deployed.

### Local browser activity

Codex implemented the sign-in and three-tab walkthrough from the approved UI brief, using the existing reviewer routes. The UI Design System skill guided shared CSS tokens, responsive layout, contrast, focus, and reduced-motion behavior. Code0's completed server review is recorded above; no additional Code0 UI review or implementation is claimed, and VS Code control was left to the coordinator.

All four real Chromium walkthrough tests and the Vite build passed. Desktop and 390 px screenshots were inspected. The coordinator separately reported a successful in-app browser pass with an isolated local fixture, covering sign-in, all four agent outcomes, approval while rolling, apply at 10%, replay refusal, one Applied row after reload, and reset. Its desktop feedback led to moving the single Run demo agent action beside the rollout summary; the 1280×720 viewport regression passes initially and after reset. This coordinator verification is distinct from personal verification by Denel.

### Local Render preparation

The production entry point now accepts the host's `PORT` and binds to `0.0.0.0` when it is supplied, while keeping the default local listener at `127.0.0.1:3001`. The [deployment guide](DEPLOYMENT.md) records the build/start commands, Node pin, Atlas connection, health check, HTTPS origin, and server-only secrets. Hosted `AGENT_TOKEN` must remain unset. Render's official proxy documentation was reviewed; Express proxy trust remains unchanged, and the guide records the resulting shared-IP throttle limitation.

`npm run check:production` passed against the actual built application with an isolated loopback server and temporary MongoDB database. It verified the configured port, built assets, database health, disabled bearer access, Secure/HttpOnly/SameSite cookie flags, exact-origin checks, and approval/apply/retry with one persisted Applied event at 10%. Cleanup completed successfully. The frozen-install dry run and final diff checks passed, the five approved planning files retained their original hashes, and the development app remained healthy. This check simulates an HTTPS origin over local HTTP; it does not verify hosted TLS, Atlas, or Render ingress. No push, external provisioning, or deployment was performed.

## Milestone limits

This is a local fixture-backed simulation, not a production deployment controller. Direct bearer calls use one configured agent workspace; reviewer demo calls use isolated session workspaces. Expiry is enforced by the API; automatic deletion is not configured. Sign-in throttling is per process, so a restart clears it. Reset preserves older workspace data and can leave an unused fresh workspace if session rotation fails.

An Allowed event records permission to read, not proof the client received the response. A lost write acknowledgement can leave a record and its audit committed despite a `503`. Observation and pause-request retries can create additional records. Apply guards prevent a consumed request from changing state twice, but do not promise exactly-once response delivery.

Deployment and GitHub publication remain separate milestones. Browser automation currently targets Chromium; no Safari or Firefox pass is claimed.
