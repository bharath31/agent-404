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
| **Database &amp; Infra** | **Zero database or vector store to manage** | Provision Neon Postgres + `pgvector` |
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

## Self-host the app on Cloudflare Workers

Deploy the full Next.js app (dashboard, auth, API, crawler, and static assets) to your own Worker with OpenNext. This is separate from the hosted service and from the `@agent404/cloudflare` adapter for **customer sites**. The button sets up the Worker and Workers Builds, not the external services or scheduler.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/bharath31/agent-404)

### 1. Prepare the instance

- Use Node.js 24 LTS for the Workers build and local tooling (tested on 24.22.1, the Workers Builds default at validation). OpenNext's Node.js `proxy.ts` support is experimental. Check [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) for SSR and crawling; prefer Paid for a production crawler and confirm CPU, subrequests, and startup limits before enabling traffic.
- Provision a **separate Neon Postgres database or branch** with `pgvector` available and permission to enable it. The app does not use D1 or Vectorize.
- Create a **separate Auth0 Regular Web Application**. Grant its client `read:users` and `create:users` on the Auth0 Management API. Enable the `Username-Password-Authentication` database connection for that client so the app can create users. Add the instance origin (and any return URLs you use) to the app's Allowed Logout URLs. The app issues and verifies its own OTP and sends it via **Resend**, not via Auth0 email templates.
- In Resend, verify a sender domain and create a sending key. Choose the final, direct HTTPS origin of the Worker (`workers.dev` or a custom domain), without a path or redirect. Redirects can break browser preflight.

Use [`.dev.vars.example`](.dev.vars.example) as the runtime input checklist:

| Input | Where to set it | Value |
|---|---|---|
| `DATABASE_URL` | Worker secret | Connection string for the isolated Neon database |
| `AUTH0_CLIENT_SECRET` | Worker secret | Auth0 app client secret |
| `AUTH0_SESSION_ENCRYPTION_KEY` | Worker secret | Random value of at least 32 characters (e.g. `openssl rand -hex 32`) |
| `RESEND_API_KEY` | Worker secret | Resend sending key |
| `CRON_SECRET` | Worker secret | Separate random bearer credential; it also grants access to operator endpoints |
| `APP_BASE_URL` | Worker runtime variable | Final HTTPS instance origin; takes precedence over legacy `BASE_URL`. If neither is set, the app uses the hosted origin. |
| `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID` | Worker runtime variables | Auth0 tenant hostname (no scheme) and app client ID |
| `RESEND_FROM` | Worker runtime variable | Verified sender, e.g. `agent-404 <otp@your-domain.example>` |

Lexical matching works without embeddings. For vector matching, add `EMBEDDING_API_KEY` as a runtime secret for an OpenAI-compatible embeddings API that supports 768 dimensions. The defaults target OpenRouter with `openai/text-embedding-3-small`; set `EMBEDDING_API_URL` and `EMBEDDING_MODEL` to use another provider. If using the optional Workers AI REST integration (`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` at runtime), issue a separate inference-scoped token; do not reuse a deployment token. Keep runtime secrets out of Workers **Build Variables and Secrets**, `NEXT_PUBLIC_*`, build `.env*` files, git, and logs.

### 2. Build, preview, and migrate from the repository root

```bash
git clone https://github.com/bharath31/agent-404.git
cd agent-404
npm ci
npm run build:workers
npm run test:workers     # local HTTPS workerd smoke (macOS/Linux), no services
npm run preview:workers  # local workerd, normally http://localhost:8787
```

Without bindings, `/` and `/api/health` should return `200`, `/agent-404.min.js` should retain its cache and security headers, and `OPTIONS /api/suggest` should return `204` without a redirect. The dashboard and DB-backed API return controlled `503`s. The smoke also restarts the same build with dummy bindings to check the Next proxy redirect and owner origin guard. Stop preview before adding real bindings.

Before enabling the instance, load **only the isolated `DATABASE_URL`** into your shell from a secret manager. The following commands **write to Neon**, not Cloudflare. On the second run the migration ledger should skip applied migrations. Neither build nor deploy runs migrations.

```bash
npm run db:migrate
npm run db:migrate
unset DATABASE_URL
```

For service-backed local preview, copy `.dev.vars.example` to the ignored `.dev.vars`, replace the placeholders with isolated runtime values, and restart `npm run preview:workers`. Use `npm run preview:workers -- --local-protocol https` to test secure cookies; use the preview origin in `APP_BASE_URL` and the Auth0 logout allowlist when testing logout. Do not put runtime secrets in `.env.local` for a Workers build: OpenNext can embed dotenv values in the bundle. Plain Next and Vercel still use `npm run dev` and `npm run build`; the explicit Vercel deploy command is `npm run deploy:vercel`.

### 3. Deploy to your account

- **Button / Workers Builds:** Choose your own account and Worker name. Use the repository root (`/`), Node.js 24, build command `npm run build`, and deploy command `npm run deploy`. Keep dev dependencies installed for the build (OpenNext and Wrangler are build tools). `deploy` runs a fresh OpenNext build before the Workers upload; it does not rely on artifacts from the plain Next build or invoke Vercel. Supply the example inputs in the wizard if prompted. Otherwise set them in the Worker's runtime **Settings → Variables and Secrets**; store the secret entries as encrypted secrets. If using a custom domain, add it to this Worker and ensure `APP_BASE_URL` and the Auth0 logout allowlist match before serving traffic.
- **Manual Wrangler path:** Set a unique Worker `name` in `wrangler.jsonc` in your own checkout. After `npm run build:workers`, preview locally and run `npx wrangler deploy --dry-run --outdir "$(mktemp -d)"` for a no-upload packaging check. Authenticate with `npx wrangler login` or your own least-privilege deployment credentials. Set the final HTTPS origin in your private `.dev.vars` (not your preview origin), then run `npm run deploy -- --secrets-file .dev.vars`. This **uploads a Worker version and its assets and sets runtime secrets** in your account. `--secrets-file` stores all supplied values as secrets, including the non-sensitive settings. Alternatively, deploy and configure runtime bindings in the dashboard before using the instance.

### 4. Verify the instance and schedule crawls

1. Check `/`, `/api/health`, and the public script at the final origin. Send `OPTIONS /api/suggest` with `Origin` and `Access-Control-Request-Method: POST`; expect `204`, not a redirect.
2. Complete real OTP login and logout, check the secure rolling cookie, and confirm an owner write works from the instance origin and fails cross-origin. Register a public domain you control that is not a disposable CI smoke domain; confirm suggestions and owner reindex are blocked before verification. Verify using DNS TXT or the direct `/.well-known/agent-404.txt` response, then confirm pages are indexed **after** the verification response. Test a recovery using the generated adapter `apiBase` or script `data-api-base` pointing at your instance. With embeddings enabled, verify a stored 768-dimensional vector and a successful lookup.
3. On the migrated instance, confirm unauthenticated `GET /api/cron` returns `401`. Test a bounded authorized run manually with `Authorization: Bearer <CRON_SECRET>`, or configure **one external HTTP scheduler** to send that header. Start at `0 3 * * *` UTC, prevent overlapping calls, protect the bearer as an admin credential, and monitor processing and backlog before increasing cadence. The button does not install a schedule; leave it manual if you do not configure one. Cron's due-site selection is **not** restricted to verified sites; suggestions, writes, and owner reindex retain separate verification gates.

Next's `after()` runs request-triggered work such as the first crawl after verification and telemetry writes. It is neither cron nor a durable queue. Check that those writes complete; the initiating HTTP response does not prove they did.

| Validation | Coverage |
|---|---|
| Plain Next and SDK/CLI | `npm run verify` and the local Playwright suite passed. |
| Local HTTPS workerd | Credential-free routes, asset headers and preflight; dummy-binding proxy, origin, rolling-cookie, logout redirect and unauthorized cron checks passed without external services. |
| Wrangler dry-run | Root Worker and assets bundled without an account upload. This does not validate account limits or dashboard setup. |
| Live integrations / dashboard deployment | Not exercised. Neon migrations, real OTP, a DB-backed owner write, verified-domain crawl and `after()` persistence, recovery/embeddings, and authorized cron remain instance acceptance checks. |

---

## Technology Stack

- **Framework**: Next.js App Router on Node.js/Vercel or Cloudflare Workers with OpenNext
- **Database**: Neon Postgres with `pgvector`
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
