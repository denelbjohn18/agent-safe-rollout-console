# Render deployment readiness

This is a local deployment preparation guide. No Render service, Atlas cluster, public push, or deployment was created by this milestone. The coordinator reported that Render CLI status returned `401` and the public GitHub origin was still empty. Those external prerequisites remain separate from the verified local application.

## Service settings

Use a Render **Node web service** with the repository root as its working directory once the source is published through an authorized step.

| Setting | Value |
| --- | --- |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check path | `/api/health` |
| Node version | `.node-version` pins the locally tested `22.23.1`. |

The build explicitly includes development dependencies because Vite is needed to create `dist`. The running Express service serves both that build and `/api` from the same origin. Render supports the root `.node-version` file; a dashboard `NODE_VERSION` setting takes precedence. [Render Node version configuration](https://render.com/docs/node-version)

`server/index.js` reads a numeric `PORT` and binds to `0.0.0.0` when it is provided, as Render requires. Without `PORT`, local behavior remains `127.0.0.1:3001`. `BIND_HOST` is an explicit override for isolated local checks; leave it unset on Render. Render supplies `PORT` and defaults it to `10000`. [Render port binding](https://render.com/docs/web-services#port-binding)

The health route performs a MongoDB ping and returns `200` only when it succeeds, or `503` on failure. Configure an HTTP health check instead of relying only on an open TCP port. [Render health checks](https://render.com/docs/health-checks)

## Server environment

Configure these in Render's server environment, never in frontend variables or committed files:

| Variable | Hosted value |
| --- | --- |
| `NODE_ENV` | `production` |
| `MONGODB_URI` | Atlas driver connection string including the intended database name. |
| `APP_ORIGIN` | Exact canonical HTTPS origin, for example `https://<your-service>.onrender.com`, with no path or trailing slash. Use the custom domain instead if that is the canonical entry point. |
| `DEMO_ACCESS_CODE` | A separate generated reviewer access code, shared privately. |
| `SESSION_SECRET` | A separately generated high-entropy signing secret, such as 32 random bytes encoded as hex. |
| `AGENT_TOKEN` | **Leave unset.** Hosted demo actions use the server-side dispatcher through reviewer sessions. |

Do not set `AGENT_WORKSPACE_ID` for the hosted walkthrough. Each sign-in creates and seeds an isolated workspace automatically; no local fixture data or seed command is required. An unset `AGENT_TOKEN` disables direct bearer-agent calls with `401` while the fixed reviewer demo actions continue to work.

An Atlas URI has this shape; obtain the real value from the cluster's **Connect → Drivers** flow:

```text
mongodb+srv://<database-user>:<url-encoded-password>@<cluster-host>/release_ledger?retryWrites=true&w=majority
```

Use an Atlas database user with access to the intended database and allow the Render service's outbound IP ranges in Atlas Network Access. Atlas requires TLS and an allowed source IP. [Atlas driver connection instructions](https://www.mongodb.com/docs/atlas/driver-connection/)

The service's Render **Connect → Outbound** tab lists the region-specific CIDR ranges to allow. These ranges are shared within the region; use the actual service's values rather than copying example addresses. [Render outbound IP addresses](https://render.com/docs/outbound-ip-addresses)

## HTTPS, cookies, and proxy behavior

Render terminates public HTTPS and forwards HTTP to the application internally. Keep `APP_ORIGIN` set to the public HTTPS origin. The reviewer module derives the cookie's `Secure` flag from that trusted configuration, so its `HttpOnly`, `SameSite=Strict` cookie works without enabling proxy trust or adding an application HTTPS redirect. Every reviewer write still checks the exact `Origin`. [Render public connection model](https://render.com/docs/web-services#connecting-from-the-public-internet)

Express `trust proxy` remains at its default `false`. No guessed `true` or hop count was added. Render's current client-IP guidance distinguishes public Cloudflare ingress from private network traffic and notes that forwarded headers alone do not establish trusted ingress. Express also warns that broad proxy trust can accept caller-controlled forwarded values. [Render client-IP guidance](https://render.com/articles/host-pocketbase-on-render#making-pocketbase-see-the-real-client-ip), [Express proxy configuration](https://expressjs.com/en/guide/behind-proxies/)

This has a material hosted limitation: failed sign-ins can share a throttle bucket for a proxy socket address, and the in-memory throttle is per process. Per-client hosted throttling is **not verified**. Verify the actual public/private ingress chain and forged-header behavior before selecting a trusted proxy or client-IP policy. Local tests prove that a supplied forwarded header cannot bypass the current limit.

## Local production smoke check

With the existing local MongoDB container running:

```sh
npm run build
npm run check:production
```

The checker launches the real production entry point on an isolated loopback port, serves the built HTML and JavaScript, and uses a uniquely named temporary MongoDB database. It leaves the child agent token unset and supplies temporary reviewer secrets. It checks database health, HTTPS-origin cookie flags, a fixed demo run, approval, apply/retry, and persisted audit/state. Cleanup stops that child process and drops only its generated test database; it preserves the application database and running development server.

HTTPS is simulated here by configured origin and cookie/header checks over loopback HTTP. This is not a hosted TLS or Render ingress test. The checker refuses non-loopback MongoDB URIs and never contacts Render or Atlas.

Publication, Render authentication/provisioning, Atlas setup, and the final hosted browser/idle-wake check remain outstanding. No credentials or services were provisioned to bypass those steps.
