# Agent 404 Adapters & Middleware

This directory contains client-side and HTTP-layer integration adapters for customer web applications to connect with the [agent404.bharath.sh](https://agent404.bharath.sh) suggestion engine.

Get your read-only public API key (`pk_...`) by registering your domain at **[agent404.bharath.sh](https://agent404.bharath.sh)**. The hosted service handles sitemap crawling, vector embeddings, and real-time bot analytics out of the box with zero database infrastructure to manage.

## Available Adapters

### 1. Cloudflare Workers (`adapters/cloudflare.ts`)
Run 404 recovery as an edge reverse proxy in front of any documentation or marketing site.
```ts
import { agent404Worker } from "./adapters/cloudflare.js";

export default agent404Worker({
  apiKey: "pk_your_public_key",
  origin: "https://docs.example.com",
});
```

### 2. Next.js (`adapters/next.ts`)
Middleware for Next.js App Router and Pages Router.
```ts
import { agent404 } from "./adapters/next.js";

export const middleware = agent404({
  apiKey: process.env.NEXT_PUBLIC_AGENT404_KEY!,
});
```

### 3. Express (`adapters/express.ts`)
Express handler helper for server-rendered 404 recovery.
```js
import { recoverExpress404 } from "./adapters/express.js";

app.use(async (req, res) => {
  const recovered = await recoverExpress404(req, "<h1>Not Found</h1>", {
    apiKey: process.env.AGENT404_KEY,
  });
  res.status(404);
  recovered.headers.forEach((v, k) => res.setHeader(k, v));
  res.send(await recovered.text());
});
```

### 4. Netlify Edge (`adapters/netlify.ts`)
Netlify Edge middleware for edge 404 interception.
```ts
import { agent404Netlify } from "./adapters/netlify.js";

export default agent404Netlify({ apiKey: Netlify.env.get("AGENT404_KEY")! });
```

## Standalone Starter Templates
For 1-click deployment starters, see the `templates/` directory:
- `templates/cloudflare-worker-proxy/` — Ready-to-deploy standalone Cloudflare Worker reverse proxy
- `templates/nextjs-starter/` — Standalone Next.js middleware starter
