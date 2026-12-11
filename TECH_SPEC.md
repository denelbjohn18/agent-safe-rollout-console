# Technical spec

Use the existing React/Vite, Node/Express, and MongoDB starter. Keep Docker Compose for local development. For the hosted demo, serve the Vite build and Express API together on one HTTPS origin using a Render web service and MongoDB Atlas. Use the host’s `PORT` and keep `MONGODB_URI` and credentials in server environment settings. The app simulates the deployment controller by changing a stored rollout’s state. [Render Express deployment guide](https://render.com/docs/deploy-node-express-app) · [Atlas cluster setup](https://www.mongodb.com/docs/atlas/tutorial/deploy-free-tier-cluster/)

## Permissions and API

| Actor | Allowed actions |
| --- | --- |
| CI fixture | Provides the pass/fail verdict and check time when the demo is seeded. The API treats those fields as read-only. |
| Demo agent | Uses a server-held identity scoped to Checkout in one workspace. It can read a rollout, attach an observation, request a pause, and apply an approved pause. The local tool API accepts a scoped bearer token for direct testing. |
| Reviewer | Signs in with the demo access code to view, approve, deny, or restart the workspace assigned to that session. |

- `POST /api/agent/tools` accepts `get_rollout`, `add_observation`, `request_pause`, or `apply_pause`. Express resolves the actor and allowed services from the credential, checks the tool and target, and validates the input before running it. Use `400` for invalid input, `401` for missing or invalid credentials, `403` for disallowed actions or targets, and `409` for approval or state conflicts.
- Reviewer endpoints provide demo sign-in, rollout and audit reads, and an approve/deny action by request ID. Use `DEMO_ACCESS_CODE` and `SESSION_SECRET` server-side. Throttle sign-in attempts and use a same-origin reviewer session with an `HttpOnly`, `SameSite=Strict` cookie, `Secure` on HTTPS, and an origin check for writes.
- The signed-in demo buttons trigger fixed scenarios on the server. Resolve the workspace from the session and run each call through the same scoped tool dispatcher as the agent API. The agent and reviewer have distinct identities. The browser receives outcomes and request IDs, with agent credentials held on the server. Keep `AGENT_TOKEN` local for direct API testing.

## Data in MongoDB

One MongoDB document per reviewer workspace holds the records below. This keeps the pause and its audit event atomic, and each reviewer’s state independent. On reset, switch the session to a fresh seeded workspace so older requests become inaccessible to that session. Expire demo sessions and workspaces after 24 hours.

| Record | Fields that matter |
| --- | --- |
| Rollout | ID, service, candidate and stable versions, rollout state, traffic percent, state revision, CI verdict and check time, and the seeded metrics comparison. |
| Observation | ID, rollout ID, agent ID, bounded note, evidence snapshot, and time. Express copies metrics from the fixture for the requested rollout. |
| Pause request | ID, requesting agent, rollout ID and revision, observation ID, and status (`pending`, `approved`, `rejected`, `applied`). Record the reviewer and decision time, approval expiry, and apply time as those events happen. |
| Audit event | Time, request ID when available, actor, tool or decision, target, outcome, and a short reason. Keep credentials and raw request bodies out of the log. |

## Pause rules

1. The agent requests a pause against a specific active rollout and cites its saved observation. Express records `Requested`. The rollout stays active at its current traffic percentage.
2. The reviewer can approve or deny only a pending request. Approve checks the rollout revision the reviewer saw, records `Approved`, and grants a five-minute, single-use permit held by the server. The request ID identifies the permit. The grant binds the requesting agent, pause action, rollout, and revision.
3. The agent calls `apply_pause` with the rollout and request IDs. Express rechecks scope, identity, grant status, expiry, and rollout revision. One conditional MongoDB write consumes the grant, sets the rollout to `paused`, advances its revision, and appends `Applied`. It preserves the traffic percentage. Return success after the write succeeds. [MongoDB atomic writes](https://www.mongodb.com/docs/manual/core/write-operations-atomicity/)
4. Denied, expired, stale, mismatched, and repeated attempts leave rollout state alone. Use `Rejected` for a reviewer denial and `Already applied` for an apply retry after success. Audit agent attempts and reviewer decisions. The audit log is append-only through the app.
