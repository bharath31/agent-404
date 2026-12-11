# agent-404 · self-healing 404s for AI agents

**When an AI agent requests a URL you moved, send it to the replacement in one hop.**

Agents like Cursor, Claude Code, Copilot and Perplexity Search request URLs from training data that no longer exist. They don't run client-side JavaScript, so a normal 404 page gives them nothing to recover with — so they hallucinate a plausible endpoint or drop the citation. agent-404 intercepts the 404 at the HTTP layer and returns ranked destinations in `Link: rel="alternate"` headers, `schema.org` JSON-LD, and a JSON body.

[**Hosted service →**](https://agent404.bharath.sh) · [Audit your docs](#audit-your-docs-from-the-cli) · [How it works](#how-it-works) · [Self-host](#self-host)

[![CI](https://github.com/bharath31/agent-404/actions/workflows/ci.yml/badge.svg)](https://github.com/bharath31/agent-404/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@agent404/next?label=%40agent404%2Fnext)](https://www.npmjs.com/package/@agent404/next)
[![MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)

> [!NOTE]
> **Open source, MIT, no SLA.** The hosted instance at `agent404.bharath.sh` runs the same code in this repo. Self-hosting needs your own Auth0 tenant, Resend account and database. Use this to make your docs resilient, not as a substitute for fixing broken links.

## The problem

You renamed `/v1/authentication` to `/v2/auth`. Humans find the new page. Agents keep requesting the old one for months, because it's in their training data.

A 404 tells an agent *nothing*. A recovery response tells it *exactly where to go*:

```http
HTTP/1.1 404 Not Found
Link: </v2/auth>; rel="alternate"
Content-Type: text/html
```

```json
{
  "deadUrl": "https://docs.example.com/v1/authentication",
  "suggestions": [
    { "url": "https://docs.example.com/v2/auth", "score": 0.94, "matchType": "moved" }
  ],
  "jsonLd": { "@context": "https://schema.org", "@type": "ItemList", "itemListElement": ["…"] }
}
```

## Quick install

Register a domain at [agent404.bharath.sh](https://agent404.bharath.sh) to get a read-only public key (`pk_…`), then add the middleware for your stack.

**Next.js**

```sh
npm install @agent404/next
```

```ts
// middleware.ts
import { agent404 } from "@agent404/next";

export const middleware = agent404({ apiKey: process.env.AGENT404_PUBLIC_KEY! });

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
```

**Cloudflare Workers**

```sh
npm install @agent404/cloudflare
```

```ts
import { agent404Worker } from "@agent404/cloudflare";

export default agent404Worker({
  apiKey: "pk_your_public_key",
  origin: "https://docs.example.com",
});
```

**Express / Node**

```sh
npm install @agent404/express
```

```ts
import { recoverExpress404 } from "@agent404/express";

app.use(async (req, res) => {
  const recovered = await recoverExpress404(req, "<h1>Not Found</h1>", {
    apiKey: process.env.AGENT404_PUBLIC_KEY,
  });
  res.status(404);
  recovered.headers.forEach((v, k) => res.setHeader(k, v));
  res.send(await recovered.text());
});
```

Also [`@agent404/netlify`](packages/netlify) and [nginx](adapters/nginx.md). Prefer a script tag? Add `agent-404.min.js` for browser-based agents — but keep the public key read-only, never a secret key in HTML.

## Hosted or self-hosted

| | [Hosted](https://agent404.bharath.sh) | Self-hosted |
|---|---|---|
| Setup | copy 3 lines of middleware | Auth0, Resend, database, cron |
| Sitemap crawl | daily, automatic | your scheduler |
| Matching | path + keywords (**lexical**) | path + keywords + **pgvector** |
| Dashboard | included | included, your data |
| Cost | free to start | your infrastructure |

## How it works

```
1. Agent requests /v1/authentication  →  404
2. Middleware asks agent-404 for candidates
3. Matcher ranks indexed pages, returns Link + JSON-LD
4. Agent retries /v2/auth and succeeds
```

The matcher scores each candidate on four weighted signals:

| Signal | Weight | Catches |
|---|---|---|
| Path segment Jaccard | `0.35` | version bumps, moved sections |
| Cosine similarity (embeddings) | `0.30` | rewrites with no shared words |
| Levenshtein | `0.20` | typos, singular/plural |
| Title / heading overlap | `0.15` | renamed pages, same topic |

Embeddings are optional. Without embedding credentials — including on the Cloudflare D1 deployment — the matcher runs lexical-only: everything except signal 2. See [status and limits](#status-and-limits).

## Audit your docs from the CLI

Find broken URLs and AI-readiness problems before an agent does:

```sh
npx agent-404 audit docs.example.com
```

Or view a report at [agent404.bharath.sh/demo](https://agent404.bharath.sh/demo).

## API

```sh
# register + get keys
curl -X POST https://agent404.bharath.sh/api/sites \
  -H "Content-Type: application/json" \
  -d '{"domain": "docs.example.com"}'

# prove ownership via DNS TXT or /.well-known/agent-404.txt
curl -X POST https://agent404.bharath.sh/api/sites/<id>/verify

# ask for recovery suggestions
curl -X POST https://agent404.bharath.sh/api/suggest \
  -H "x-api-key: pk_your_public_key" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://docs.example.com/v1/old-endpoint"}'
```

## Self-host

**Cloudflare Workers (D1).** Push to `main` deploys automatically: CI runs `verify` + workerd tests, applies D1 migrations, deploys, then polls `/api/health`. Requires `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets.

```sh
npm ci
npm run build:workers
npx wrangler d1 migrations apply agent-404-production --config wrangler.jsonc --env '' --remote
npx wrangler deploy --config wrangler.jsonc --env ''
```

Runtime secrets: `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_SESSION_ENCRYPTION_KEY`, `RESEND_API_KEY`, `RESEND_FROM`, `CRON_SECRET`, `APP_BASE_URL`. See [`.dev.vars.example`](.dev.vars.example) and [`docs/d1-storage.md`](docs/d1-storage.md).

**Node / Vercel (Postgres).** Set `DATABASE_URL`, then `npm run db:migrate` (Postgres ledger only — it does not apply SQLite migrations), then `npm run deploy:vercel`.

## Find your way around

| Area | Start here |
|---|---|
| Adapters (Next, Workers, Express, Netlify, nginx) | [`adapters/`](adapters/README.md) |
| Matching engine and scoring | [`src/engine/`](src/engine) |
| HTTP API and recovery flow | [`src/lib/http/api-handler.ts`](src/lib/http/api-handler.ts) |
| D1 schema, migrations, retention | [`docs/d1-storage.md`](docs/d1-storage.md) |
| Product spec | [`SPEC.md`](SPEC.md) |
| Contributor workflow | [`AGENTS.md`](AGENTS.md) |

## Status and limits

- **Lexical matching on D1.** The Cloudflare deployment has no vector index, so semantic matches (signal 2) are unavailable there. Postgres self-hosting keeps the full four-signal matcher.
- **No security review or SLA.** No external audit, load test or uptime commitment.
- **Crawler egress is not network-pinned.** The sitemap crawler validates hosts, protocols and redirects, but `fetch` cannot be pinned to a validated DNS answer; a rebinding attack is not fully mitigated without network-level egress control.
- **Migrations are additive.** The D1 ledger (`migrations/d1/`) is separate from the Postgres ledger (`migrations/run.ts`). Neither runs automatically at build or boot.

## Contribute

```sh
npm ci
npm test              # unit + contract tests
npm run verify        # tests + all builds, as in CI
npm run test:workers  # local workerd + D1 suites
```

Start every change in an isolated worktree — see [`AGENTS.md`](AGENTS.md).

## License

[MIT](LICENSE) © [Bharath Natarajan](https://bharath.sh)
