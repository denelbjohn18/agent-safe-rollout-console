# Release Ledger

Release Ledger is a starter for a deployment and incident timeline. It includes a React screen that shows the result of an Express API ping to MongoDB.

## Run locally

Use Node.js 22.12 or later and Docker with Compose.

```sh
npm ci
docker compose up -d --wait
npm run dev
```

Open [the app](http://127.0.0.1:5173). Vite forwards `/api` requests to Express on port 3001. The local MongoDB container listens on port 27018. To use another MongoDB instance, put `MONGODB_URI` in a local `.env` file with the desired database in the connection string.

Run `npm test` for the API health response check. Run `npm run build` and `npm start` to serve the built frontend and API together on port 3001. When you finish developing, `docker compose stop` stops MongoDB and keeps its data.
