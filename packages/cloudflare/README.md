# @agent404/cloudflare

A Cloudflare Worker that reverse-proxies your origin, and on a 404 injects [agent-404](https://agent404.bharath.sh) recovery suggestions (`Link: rel="alternate"` headers, `schema.org` JSON-LD, and a rendered suggestion list) at the edge so AI crawlers and coding assistants recover in one hop instead of hallucinating.

## Quickstart

### 1. Get your free public key
Claim your documentation domain at **[agent404.bharath.sh](https://agent404.bharath.sh)**. The hosted service automatically indexes your sitemap, builds vector embeddings, and provides real-time crawler telemetry with zero infrastructure to manage.

### 2. Install

```bash
npm install @agent404/cloudflare
```

### 3. Usage

```ts
// worker.ts
import { agent404Worker } from "@agent404/cloudflare";

export default agent404Worker({
  apiKey: "pk_your_public_key", // pk_... from agent404.bharath.sh
  origin: "https://docs.example.com",
});
```

## Cloudflare Pages (`_worker.js`)

On Pages, the default origin fetch would re-enter the same Pages function and recurse (Cloudflare aborts it with error 1019). Serve probes from the static asset binding instead:

```js
import { agent404Worker } from "@agent404/cloudflare";

export default {
  async fetch(request, env) {
    return agent404Worker({
      apiKey: env.AGENT404_PUBLIC_KEY || "pk_your_public_key",
      fetchOrigin: (req) => env.ASSETS.fetch(req),
    }).fetch(request, env);
  },
};
```
