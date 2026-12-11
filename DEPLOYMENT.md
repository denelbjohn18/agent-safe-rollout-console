# Vercel deployment

Vercel serves the Vite build from `dist` and routes `/api/*` to the Express function. Both use the same HTTPS origin. The app stores each reviewer workspace in MongoDB Atlas and seeds it at sign-in. [Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite) · [Atlas integration](https://www.mongodb.com/docs/atlas/reference/partner-integrations/vercel/)

## Project and database

Use the `agent-safe-rollout-console` Vercel project in `denelbjohn18s-projects` and the `main` branch of the [public GitHub repo](https://github.com/denelbjohn18/agent-safe-rollout-console). Link the checkout with Vercel CLI. Install MongoDB Atlas on the Free plan, provision a dedicated demo cluster, and connect it only to this project’s Production environment. [MongoDB Atlas on Vercel](https://vercel.com/marketplace/mongodbatlas/atlas)

The native integration creates a dedicated Atlas project for the resource and injects its database connection into Vercel. Vercel’s dynamic outbound IPs require the integration’s broad network allowlist. Keep this cluster dedicated to the simulated rollout demo and protect access with its database credential. [Atlas network configuration for Vercel](https://www.mongodb.com/docs/atlas/reference/partner-integrations/vercel/#ip-access-lists-in-atlas-and-ip-allow-lists-in-vercel)

## Production environment

| Variable | Hosted value |
| --- | --- |
| `MONGODB_URI` | The Atlas connection injected into the Vercel project. |
| `DEMO_ACCESS_CODE` | A generated reviewer access code to share privately. |
| `SESSION_SECRET` | A separate random signing key. |
| `APP_ORIGIN` | Optional override with the exact HTTPS origin if using a different canonical domain. Otherwise the API uses `VERCEL_PROJECT_PRODUCTION_URL` for Production. |

Keep secrets in Vercel’s Production environment. Leave `AGENT_TOKEN` unset so direct bearer calls are disabled. All browser demo actions run through the reviewer session and the server-side scoped dispatcher. The sign-in throttle is in memory per function instance.

## Deploy and verify

```sh
vercel --prod
```

Open the production URL and check `/api/health` for `database: connected`. In a fresh browser, sign in with the demo code, run the agent, verify the Billing denial, approve Checkout, apply and retry, then check the separate audit events and reset the workspace. Use the production alias for the walkthrough so the reviewer’s origin matches.

For local setup and testing, see [README.md](README.md). `npm run check:production` verifies the built app on loopback with temporary MongoDB data. A hosted browser run verifies the Vercel routing, TLS, cookies, and Atlas connection.
