# agent-404

<p align="center">
  <img src="public/banner.svg" alt="agent-404 — Self-Healing 404s for AI Agents & Crawlers" width="100%">
</p>

<p align="center">
  <a href="https://agent404.bharath.sh"><img src="https://img.shields.io/badge/hosted_service-agent404.bharath.sh-10b981?style=flat&logo=cloudflare&logoColor=white" alt="Hosted Service"></a>
  <a href="https://www.npmjs.com/package/@agent404/next"><img src="https://img.shields.io/npm/v/@agent404/next?color=blue&label=npm%20@agent404/next" alt="npm package"></a>
  <a href="https://github.com/bharath31/agent-404/actions"><img src="https://img.shields.io/github/actions/workflow/status/bharath31/agent-404/ci.yml?label=tests" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
</p>

**Self-healing 404 pages for AI coding assistants, search bots, and developers.**

When you restructure documentation or deprecate an API route, AI coding assistants (Cursor, Claude Code, GitHub Copilot) and AI search engines (ChatGPT Search, Perplexity) continue to request outdated URLs from their training datasets. Because these agents never run client-rendered JavaScript, standard 404 pages cause models to hallucinate broken code or drop citations.

**agent-404** intercepts requests at the HTTP middleware layer. It returns ranked destination routes in **RFC 5988 `Link: rel="alternate"` headers**, **`schema.org/ItemList` JSON-LD**, and **JSON payloads** so agents self-correct in one hop.

> 🚀 **Get Started in 60 Seconds on [agent404.bharath.sh](https://agent404.bharath.sh):**
> Free to start with zero infrastructure to manage. `agent404.bharath.sh` provides daily sitemap synchronization, vector embeddings, edge caching (<25ms), and live agent analytics out of the box.

---

## Why Use the Hosted Cloud on [agent404.bharath.sh](https://agent404.bharath.sh)?

While the core engine is open source, running 404 recovery in production requires continuous sitemap parsing, vector embedding pipelines, edge latency optimization, and agent telemetry.

| Feature | Hosted Cloud (`agent404.bharath.sh`) | Self-Hosted Instance |
|---|---|---|
| **Setup Time** | **&lt; 60 seconds** (copy 3 lines of middleware) | 45+ minutes (DB, Auth0, cron, keys) |
| **Sitemap Crawling** | **Daily sync &amp; edge index** | Manual cron triggers and SAX parser setup |
| **Vector Embeddings** | **Managed high-dimensional embeddings** | Requires OpenAI or OpenRouter API keys |
| **Database &amp; Infra** | **No database for customers to manage** | Next.js/Vercel: Postgres + `pgvector`. Native Workers D1: [local login milestone only](#cloudflare-workers-native-d1--local-preview). |
| **Edge Performance** | **Sub-25ms global edge suggestion cache** | Self-managed multi-region routing |
| **Agent Analytics** | **Live dashboard (Cursor, Claude, ChatGPT, Perplexity)** | Build custom telemetry logging |
| **Maintenance** | **Zero ops (automatic upgrades)** | Ongoing infrastructure and key maintenance |

---

## Quick Install (HTTP Layer)

AI coding agents and search indexers (Cursor, Claude Code, ChatGPT, Perplexity) do not execute client-side JavaScript. Intercepting at the HTTP layer ensures agents receive recovery metadata before the response body finishes.

### 1. Get your free public key

Register your domain at **[agent404.bharath.sh](https://agent404.bharath.sh)** to generate your read-only public key (`pk_...`).

### 2. Add 3 lines of middleware

#### Next.js (App Router & Pages)

```bash
npm install @agent404/next
```

```ts
// middleware.ts
import { agent404 } from "@agent404/next";

export const middleware = agent404({
  apiKey: process.env.AGENT404_PUBLIC_KEY!, // pk_... from agent404.bharath.sh
});

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
```

#### Cloudflare Workers

```bash
npm install @agent404/cloudflare
```

```ts
// worker.ts
import { agent404Worker } from "@agent404/cloudflare";

export default agent404Worker({
  apiKey: "pk_your_public_key", // pk_... from agent404.bharath.sh
  origin: "https://docs.example.com",
});
```

#### Express / Node.js

```bash
npm install @agent404/express
```

```ts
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

*Also available: [`@agent404/netlify`](https://www.npmjs.com/package/@agent404/netlify) for Netlify Edge Functions and nginx (`adapters/nginx.md`).*

---

## Zero-Config Script Tag (Browsers Only)

For human visitors and headless browser agents (e.g. Browser-Use, Playwright, MultiOn), add a single script tag:

```html
<script
  src="https://agent404.bharath.sh/agent-404.min.js"
  data-site-id="your-site-id"
  data-public-key="pk_your_public_key"
  defer
></script>
```

> **Security Note:** `data-public-key` is strictly read-only (`/api/suggest`). Never expose your secret write API key in HTML. Page indexing is handled automatically in the background via verified sitemap crawls.

---

## How It Works

```
1. Cursor / Claude Code requests moved endpoint:
   GET /docs/v1/authentication

2. agent-404 Edge Middleware intercepts HTTP 404:
   ├── Hybrid Matcher queries indexed sitemap (<25ms)
   └── Evaluates Path Jaccard + pgvector Cosine Similarity

3. Response delivered with structured recovery metadata:
   HTTP/1.1 404 Not Found
   Link: </docs/v2/auth>; rel="alternate"
   Content-Type: text/html

   <script type="application/ld+json">
   {
     "@context": "https://schema.org",
     "@type": "WebPage",
     "mainEntity": {
       "@type": "ItemList",
       "itemListElement": [{ "position": 1, "url": "https://yoursite.com/docs/v2/auth" }]
     }
   }
   </script>

4. AI Agent reads alternate relation and recovers in 1 hop.
```

---

## 4-Signal Hybrid Matching Engine

Every incoming dead URL is scored against your indexed sitemap using four weighted signals:

| Signal | Weight | Purpose & Catch Category |
|---|---|---|
| **Path Segment Jaccard** | `0.35` | Tokenized path overlap, version bumps (`/v1/auth` &rarr; `/v2/auth`) |
| **pgvector Cosine Embeddings** | `0.30` | Semantic vector similarity for rewrites with no lexical overlap (`/auth` &rarr; `/security/tokens`) |
| **Levenshtein Distance** | `0.20` | Character-level typos, singular/plural differences (`/payment` &rarr; `/payments`) |
| **Keyword & Heading Overlap** | `0.15` | Matches tokens against indexed page titles and H1/H2 metadata |

---

## API Reference

The [agent404.bharath.sh](https://agent404.bharath.sh) API can also be queried directly from custom gateways, proxies, or CLI tooling.

### 1. Register a Domain

```bash
curl -X POST https://agent404.bharath.sh/api/sites \
  -H "Content-Type: application/json" \
  -d '{"domain": "docs.yourcompany.com"}'
```

Returns `id`, `apiKey` (write secret), `publicKey` (read-only for middleware/HTML), and `verificationToken`.

### 2. Verify Domain Ownership & Start Auto-Crawl

Prove domain ownership via DNS TXT or `.well-known` before suggestions go live:

```bash
# DNS TXT: _agent404.docs.yourcompany.com = <verificationToken>
# OR https://docs.yourcompany.com/.well-known/agent-404.txt

curl -X POST https://agent404.bharath.sh/api/sites/<id>/verify
```

Once verified, agent-404 automatically crawls and indexes `https://docs.yourcompany.com/sitemap.xml` and keeps embeddings refreshed.

### 3. Query Suggestions

```bash
curl -X POST https://agent404.bharath.sh/api/suggest \
  -H "Content-Type: application/json" \
  -H "x-api-key: pk_your_public_key" \
  -d '{"url": "https://docs.yourcompany.com/v1/old-endpoint"}'
```

Response:
```json
{
  "deadUrl": "https://docs.yourcompany.com/v1/old-endpoint",
  "suggestions": [
    {
      "url": "https://docs.yourcompany.com/v2/new-endpoint",
      "title": "New Endpoint Reference",
      "score": 0.94,
      "matchType": "moved"
    }
  ],
  "jsonLd": {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "name": "Page Not Found",
    "mainEntity": {
      "@type": "ItemList",
      "itemListElement": [
        {
          "@type": "ListItem",
          "position": 1,
          "url": "https://docs.yourcompany.com/v2/new-endpoint",
          "name": "New Endpoint Reference"
        }
      ]
    }
  }
}
```

---

## Audit Your Documentation CLI

Scan your documentation for 404 risks and check AI agent readiness from your terminal:

```bash
npx agent-404 audit docs.yourcompany.com
```

Or view a live interactive report at **[agent404.bharath.sh/demo](https://agent404.bharath.sh/demo)**.

---

## Cloudflare Workers native D1 — local preview

**Do not deploy this milestone to a serving instance.** The OpenNext Worker uses native D1 for one-time login codes only. Sites and keys, dashboard, reports, recovery, telemetry, and authorized maintenance are not yet ported; their data-backed routes fail with `503`, rather than read Neon or show empty data. Homepage, health, assets, and preflight still work. Signed-out dashboard requests on a bound Worker can reach login, but successful login does not make the dashboard available. This does not change the `@agent404/cloudflare` adapter for customer sites.

### Local preview (Node.js 24)

From the repository root with no real runtime credentials present:

```bash
npm ci
npm run build:workers
state="$(mktemp -d)"
npx wrangler d1 migrations apply agent-404 --config wrangler.jsonc --env '' --local --persist-to "$state"
npx wrangler d1 migrations apply agent-404 --config wrangler.jsonc --env '' --local --persist-to "$state"  # no-op
npm run preview:workers -- --config wrangler.jsonc --local-protocol https --persist-to "$state"
# After stopping preview:
rm -rf "$state"
npm run test:workers  # fresh local state and outbound Auth0/Resend fixtures (macOS/Linux)
```

`APP_DB` is declared by name, without an account database ID. Wrangler 4.171.1 resolves it for local migration and preview; the checked-in config also packages with `npx wrangler deploy --config wrangler.jsonc --env '' --dry-run --outdir "$(mktemp -d)"`. Readiness in the proxy checks the binding, not schema or database health. Build, startup, preview, and deploy do **not** apply migrations. For an intentionally isolated service-backed login preview, copy [`.dev.vars.example`](.dev.vars.example) to `.dev.vars`, replace the placeholders and set `APP_BASE_URL` to the direct preview origin. Remove `.dev.vars` before running the fixture suite. Do not pass runtime secrets through build variables, `NEXT_PUBLIC_*`, build `.env*` files, or git.

### Node.js / Vercel self-hosting

The full app on plain Next still uses `DATABASE_URL` (or `POSTGRES_URL`) with Postgres and `pgvector`. After provisioning an isolated database, set the connection string in your runtime environment and apply its **Postgres-only** ledger with `npm run db:migrate` before `npm run dev`, `npm run build`, or `npm run deploy:vercel`. It does not apply SQLite migrations. Lexical recovery is available without embedding credentials; the optional Postgres vector path uses 768-dimensional embeddings via `EMBEDDING_API_KEY`, `EMBEDDING_API_URL`, and `EMBEDDING_MODEL`.

### Future staging and cutover (operator only, after parity)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/bharath31/agent-404)

The button sets up the Worker and Workers Builds. Where automatic resource provisioning is available, Wrangler can provision the named D1 resource for an ID-less binding. The button does not apply migrations, set up Auth0 or Resend, install a cron schedule, or import records. The wizard and remote provisioning have **not** been exercised for this milestone. Do not use the button on this revision for production. Use Node.js 24 and the repository root when the release is ready, and confirm the `APP_DB` binding actually points at the intended staging database. If auto-provisioning is unavailable, create an isolated D1 database and copy `wrangler.jsonc` to the ignored `wrangler.account.jsonc` in the repository root. Set the account's staging Worker `name`, the `APP_DB` entry's `database_name` (e.g. `agent-404-staging`), and its real `database_id` there. Do not check it in. With explicit operator approval and credentials, the migration and ledger check would be:

```bash
npx wrangler d1 migrations apply agent-404-staging --config wrangler.account.jsonc --env '' --remote
npx wrangler d1 migrations list agent-404-staging --config wrangler.account.jsonc --env '' --remote
```

Verify the ledger shows no unapplied migrations before serving authenticated traffic. Set `APP_BASE_URL`, `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, and `RESEND_FROM` as runtime variables, and `AUTH0_CLIENT_SECRET`, `AUTH0_SESSION_ENCRYPTION_KEY`, `RESEND_API_KEY`, and `CRON_SECRET` as runtime secrets. Auth0 needs a Regular Web Application, `read:users` and `create:users` Management API grants, an enabled `Username-Password-Authentication` connection, and allowed logout URLs that match the instance origin. Resend needs a verified sender and a sending key. The Worker does not consume `DATABASE_URL` or `POSTGRES_URL`, even if old values remain configured.

After parity, prove real login/logout, a verified site crawl and recovery, tenant isolation, report and telemetry durability, and an authorized cron run in isolated staging. Configure one external HTTPS scheduler for `GET /api/cron` with its separate bearer and verify the schedule actually runs. Validate the workload against [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/); local workerd does not measure hosted headroom. Retain a prior Worker version and D1 recovery point. Reverting to a Worker with an unavailable Neon database is not a recovery plan.

See [D1 storage milestone](docs/d1-storage.md) for conventions, retention, remaining contracts and verifiable legacy import requirements.

---

## Technology Stack

- **Framework**: Next.js App Router on Node.js/Vercel or Cloudflare Workers with OpenNext
- **Database**: Postgres with `pgvector` on Node.js/Vercel; native D1 login-code preview on Workers
- **Embeddings**: High-dimensional semantic vectors (`text-embedding-3-small` / Cloudflare Workers AI)
- **Crawler**: Streaming SAX sitemap parser with SSRF guard and DNS pinning
- **Client Overlay**: Zero-dependency vanilla JS (<3KB gzipped)

---

## Contributing & Workflow Rules

Any new change or feature must be started in an isolated Git worktree:

```bash
git fetch origin main
git worktree add ../agent-404-<feature> origin/main -b feat/<feature>
```

See [`AGENTS.md`](AGENTS.md) for full contributor guidelines.

---

## License

[MIT](LICENSE) &copy; [Bharath Natarajan](https://bharath.sh)
