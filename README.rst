Agent-Safe Rollout Console
==========================

An on-call engineer needs to know why an agent recommends pausing a release,
what the pause would change, and whether it took effect. This console lets a
reviewer make that decision for a simulated Checkout rollout. The agent can
collect evidence and ask for a pause. Only a reviewer can approve it.

`Open the hosted demo <https://agent-safe-rollout-console.vercel.app/>`_
and select **Try the demo** to open your own Checkout workspace.

Two-minute walkthrough
----------------------

1. Select **Try the demo**. Checkout starts with 10% of requests
   on the new version. The seeded CI check has passed.
2. Set the share on the new version to **25%**, the new-version error rate
   to **5.2%**, and the request count to **1,000**. The preview says
   **Ask to pause**. At 500 requests it asks for more data. With 1,000 requests
   and errors below 2.4%, it recommends continuing.
3. Select **Run demo agent**. Billing is blocked because the agent is scoped
   to Checkout. The agent saves the five-minute sample and asks for a pause.
4. Open **Review pause request**. Compare the new version's 5.2% error rate
   with the previous version's 0.4%. Select **Approve pause**. Checkout
   continues rolling at 25% until the agent uses the approval.
5. Select **Run agent to pause**. Checkout stops expanding and keeps the new
   version at 25%. **Try pausing again** confirms the approval was already
   used. Open **View history** for the request, approval, pause, and retry.

Use **Reset demo** for a fresh run. Each reviewer has an independent workspace.

.. image:: docs/rollout-review.png
   :alt: Checkout pause review comparing 5.2% and 0.4% errors and previewing a pause at 25% of requests.

*The reviewer sees the saved evidence and the effect on traffic before approving a pause.*

Design and stack
----------------

React and Vite render the console. A Node.js and Express API validates requests
and handles sessions, agent actions, and reviewer decisions. MongoDB stores
each workspace with its rollouts, observations, approvals, and history.
Vercel serves the frontend and API from the same origin, with MongoDB Atlas
for storage. Docker Compose runs MongoDB locally.

- `Recommendation rules <shared/checkout-simulation.js>`_ use the same
  thresholds in the browser preview and server. The server validates the
  inputs and saves the sample with its recommendation when the agent runs.
- `Reviewer routes <server/reviewer.js>`_ use a signed, HTTP-only cookie.
  Writes require the configured origin. The server resolves the workspace
  and the agent's scope from credentials. The browser never receives the
  agent token.
- `Agent tools <server/agent-tools.js>`_ use the saved observation and rollout
  revision to request a pause. A reviewer grants five minutes to apply that exact
  action. One conditional MongoDB update consumes the grant, pauses the
  rollout, and appends the history event. Expired, outdated, or already-used
  approvals cannot change the rollout. CI is owned by the fixture. The Checkout
  summary shows the actions from the run that created the selected request.

The approval step draws on `CodeZero's Planned mode
<https://www.frigga.cloud/docs/code0/execution-modes>`_. The evidence view takes
inspiration from `Vörr's use of runtime and deployment context
<https://www.frigga.cloud/docs/use-cases/build-a-feature>`_. The demo uses a
scripted agent and simulated metrics. A pause changes a workspace record in
MongoDB.

Run locally
-----------

Use Node.js 22.12 or newer and Docker with Compose. The repository pins Node
22.23.1 in ``.node-version``.

.. code-block:: sh

   git clone https://github.com/denelbjohn18/agent-safe-rollout-console.git
   cd agent-safe-rollout-console
   cp .env.example .env
   npm ci
   docker compose up -d --wait

Set ``SESSION_SECRET`` in ``.env``.
Use a generated signing key such as the output of ``openssl rand -hex 32``.
Leave ``APP_ORIGIN`` at ``http://127.0.0.1:5173`` for Vite. Keep secrets in the
ignored environment file.

.. code-block:: sh

   npm run dev

Open `the local console <http://127.0.0.1:5173/>`_ and select **Try the demo**
to start a reviewer session and seed its workspace. Vite proxies
``/api`` to Express on port 3001, with MongoDB listening on port 27018.

To serve a production build locally, stop the dev server, set
``APP_ORIGIN=http://127.0.0.1:3001``, then run ``npm run build`` and ``npm start``.
For direct local agent API checks, set ``AGENT_TOKEN``, run ``npm run seed``,
then start the API and run ``npm run check:local``.

Verify the build
----------------

.. code-block:: sh

   npm test
   RUN_MONGO_TESTS=1 node --env-file-if-exists=.env --test server/*.mongo.test.js
   npm run build
   npm run check:production
   npx playwright install chromium
   npm run test:browser

Keep MongoDB running for the integration and production checks. Run the
Chromium tests with the dev server running and ``APP_ORIGIN`` pointing to it.
The HTTP tests cover access, validation, and error responses. MongoDB tests
use temporary databases to check persisted evidence, revision and expiry
checks, and simultaneous apply attempts. The browser tests exercise the
reviewer flow, session isolation, concurrent tabs, mobile keyboard navigation,
reduced motion, and recovery from a failed refresh. The release passed 41
unit and HTTP tests, 38 MongoDB cases, eight Chromium tests, the Vite build,
and the production-mode smoke check.

How I used Code0
----------------

I used the `CodeZero VS Code extension
<https://marketplace.visualstudio.com/items?itemName=frigga.code0>`_ in
Planned mode. I reviewed the scoped-read plan before implementation. Codex
made the changes and ran the checks described here.

**Scoped rollout reads.** CodeZero traced Express to MongoDB and proposed
checking Checkout scope before querying, projecting the exact rollout, and
waiting for the audit write before returning. Codex verified that Checkout
was allowed, Billing was blocked, and both events were persisted through
``npm run check:local`` and the MongoDB suite.

**Evidence and pause requests.** CodeZero specified per-tool inputs and
checked how a saved observation binds to its agent, rollout, and revision.
Codex verified that invalid observations were refused and a valid observation
and pause request persisted with distinct events while the rollout continued.

**Approval and apply.** CodeZero reviewed the expiry checks and found a
sign-in throttle race. It checked the throttle fix in source. Codex ran HTTP
and MongoDB regressions for the throttle, delayed expiry, and competing apply
calls. Only one apply changed the rollout and recorded an application event.

Planned mode helped identify which files and edge cases to review before
editing. The timing behavior needed a running API and database to verify.

Demo limits
-----------

Metrics, CI, and deployment state are simulated. Reviewer sessions and demo
workspaces expire after 24 hours. Reset starts a fresh workspace and retains
the old records. Expired data needs separate cleanup. The session creation throttle
is held in memory per server instance. Browser automation targets Chromium.
