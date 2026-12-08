import type { Metadata } from "next";
import Link from "next/link";
import { DomainStartForm, IntegrationWorkbench } from "./landing-client";
import styles from "./public.module.css";

export const metadata: Metadata = {
  title: "agent-404 — Self-healing 404s for AI agents & crawlers",
  description:
    "Prevent AI agents from hallucinating on dead links. agent-404 answers any 404 at the HTTP layer with RFC Link headers and JSON-LD recovery evidence.",
};

const Arrow = () => <span aria-hidden="true">↗</span>;

export default function LandingPage() {
  return (
    <main className={styles.publicPage}>
      <header className={styles.publicNav}>
        <Link className={styles.brand} href="/" aria-label="agent-404 home">
          <span className={styles.brandMark}>404</span>
          <span>agent-404</span>
        </Link>
        <nav aria-label="Primary navigation">
          <Link href="/demo">Live audit</Link>
          <a href="https://github.com/bharath31/agent-404" target="_blank" rel="noreferrer">
            GitHub <Arrow />
          </a>
          <Link className={styles.navButton} href="/auth/login?return_to=/dashboard">
            Dashboard
          </Link>
        </nav>
      </header>

      <section className={styles.hero}>
        <div className={styles.heroCopy}>
          <h1>
            Your pages moved.
            <span>Agents still recover.</span>
          </h1>
          <p className={styles.heroDescription}>
            agent-404 answers dead URLs at the HTTP layer — docs, product, pricing, any page in your
            sitemap. Cursors and crawlers get the closest live page in a Link header, while your
            404 stays honest. <strong>Three lines, under 25ms.</strong>
          </p>
          <DomainStartForm />
          <ul className={styles.proofStrip} aria-label="Product highlights">
            <li><strong>3 lines</strong> middleware</li>
            <li><strong>&lt;25ms</strong> at the edge</li>
            <li><strong>60s</strong> to install</li>
            <li><strong>MIT</strong> open source</li>
          </ul>
        </div>

        <div className={styles.heroEvidence} data-ui aria-label="Live recovery protocol trace">
          <div className={styles.evidenceTopbar}>
            <span>Request trace</span>
            <span>edge · 18ms</span>
          </div>
          <div className={styles.requestLine}>
            <span className={styles.method}>GET</span>
            <code>/api/v1/authentication</code>
            <span className={styles.status404}>404</span>
          </div>
          <div className={styles.traceRail}>
            <div className={styles.traceStep}>
              <span>A</span>
              <div>
                <strong>Matcher</strong>
                <code>96.4% · moved</code>
              </div>
            </div>
            <div className={styles.traceStep}>
              <span>B</span>
              <div>
                <strong>Evidence</strong>
                <code>Link + JSON-LD</code>
              </div>
            </div>
            <div className={`${styles.traceStep} ${styles.traceDestination}`}>
              <span>→</span>
              <div>
                <strong>Destination</strong>
                <code>/api/v2/auth</code>
              </div>
            </div>
          </div>
          <pre className={styles.responseEvidence}>
            <code>{'HTTP/1.1 404 Not Found\nLink: </api/v2/auth>; rel="alternate"\nX-Agent-404-Score: 0.964'}</code>
          </pre>
        </div>
      </section>

      <section className={styles.agentBand} aria-label="Compatible AI agents">
        <span>Recovers the agents that remember your old URLs</span>
        <ul>
          <li>ClaudeBot</li>
          <li>GPTBot</li>
          <li>PerplexityBot</li>
          <li>Cursor</li>
          <li>Browser agents</li>
        </ul>
      </section>

      <section className={styles.protocolSection}>
        <div className={styles.sectionHeading}>
          <h2>A 404 can be honest and useful.</h2>
          <p>
            Keep the correct status. Attach the evidence an automated client needs to recover in one
            hop. Measure whether it followed.
          </p>
        </div>
        <ol className={styles.protocolGrid}>
          <li>
            <span>Request</span>
            <strong>Intercept the dead route</strong>
            <p>The adapter runs only after your app resolves the request as missing.</p>
          </li>
          <li>
            <span>Match</span>
            <strong>Rank the current sitemap</strong>
            <p>Path, language, metadata, and semantic signals pick the closest live document.</p>
          </li>
          <li>
            <span>Evidence</span>
            <strong>Return portable hints</strong>
            <p>Standards-based Link and JSON-LD work across crawlers without a product client.</p>
          </li>
          <li>
            <span>Follow</span>
            <strong>Observe the recovery</strong>
            <p>The dashboard connects suggestion to follow, so you see what was saved.</p>
          </li>
        </ol>
      </section>

      <section className={styles.installSection}>
        <div className={styles.sectionHeading}>
          <h2>Small adapter. Managed index.</h2>
          <p>
            Keep the integration beside routing. agent-404 handles sitemap sync, matching, telemetry,
            and diagnostics.
          </p>
          <Link className={styles.textLink} href="/demo">
            Inspect a live response <Arrow />
          </Link>
        </div>
        <IntegrationWorkbench />
      </section>

      <section className={styles.operatingSection}>
        <div className={styles.sectionHeading}>
          <h2>One place to see if it works.</h2>
        </div>
        <div className={styles.operatingGrid}>
          <article>
            <span className={styles.label}>Portfolio</span>
            <h3>Every site, one status</h3>
            <p>Switch between domains without stacking dashboards or mixing evidence.</p>
          </article>
          <article>
            <span className={styles.label}>Diagnosis</span>
            <h3>One next action</h3>
            <p>Verification, indexing, install health, and recovery have distinct fixes.</p>
          </article>
          <article>
            <span className={styles.label}>Evidence</span>
            <h3>Protocol, not a vanity score</h3>
            <p>See the request, alternate destination, agent category, latency, and follow.</p>
          </article>
        </div>
      </section>

      <section className={styles.finalCta}>
        <h2>Give old URLs a route forward.</h2>
        <p>Your next broken link can recover itself. Claim your domain and watch it follow.</p>
        <div className={styles.finalActions}>
          <Link className={styles.primaryButton} href="/auth/login?return_to=/dashboard">
            Claim your domain
          </Link>
          <Link className={styles.secondaryButton} href="/demo">
            Run an audit
          </Link>
        </div>
      </section>

      <footer className={styles.publicFooter}>
        <span className={styles.brand}>agent-404</span>
        <span>Open source adapters · Managed recovery</span>
        <div>
          <Link href="/llms.txt">llms.txt</Link>
          <a href="https://github.com/bharath31/agent-404" target="_blank" rel="noreferrer">
            Source
          </a>
        </div>
      </footer>
    </main>
  );
}
