# @agent404/express

Express helper that turns your app's 404 handler into an [agent-404](https://agent404.bharath.sh) recovery response (`Link: rel="alternate"` headers, `schema.org` JSON-LD, and a rendered suggestion list) so AI crawlers and coding assistants recover in one hop instead of hallucinating.

## Quickstart

### 1. Get your free public key
Claim your documentation domain at **[agent404.bharath.sh](https://agent404.bharath.sh)**. The hosted service automatically indexes your sitemap, builds vector embeddings, and provides real-time crawler telemetry with zero infrastructure to manage.

### 2. Install

```bash
npm install @agent404/express
```

### 3. Usage

```js
// server.js
import { recoverExpress404 } from "@agent404/express";

app.use(async (req, res) => {
  const recovered = await recoverExpress404(req, "<h1>Not Found</h1>", {
    apiKey: process.env.AGENT404_PUBLIC_KEY, // pk_... from agent404.bharath.sh
  });
  res.status(404);
  recovered.headers.forEach((v, k) => res.setHeader(k, v));
  res.send(await recovered.text());
});
```

