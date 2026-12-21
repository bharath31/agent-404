import { headers } from "next/headers";
import Link from "next/link";
import { buildJsonLd } from "../../adapters/core";
import { selfRecovery } from "../lib/self-recovery";
import styles from "./not-found.module.css";

export default async function NotFound() {
	const requestHeaders = await headers();
	const pathname =
		requestHeaders.get("x-next-pathname") ||
		requestHeaders.get("x-matched-path") ||
		requestHeaders.get("x-invoke-path") ||
		"/";
	const { suggestions, matched } = selfRecovery(pathname);
	const jsonLd = JSON.stringify(buildJsonLd(suggestions)).replace(/</g, "\\u003c");
	return (
		<main className={styles.page}>
			<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
			<nav>
				<Link href="/" className={styles.brand}><span>404</span> agent-404</Link>
			</nav>
			<section className={styles.content}>
				<div className={styles.copy}>
					<p>HTTP 404 · no indexed route</p>
					<h1>This path ends here. You do not have to.</h1>
					<p>
						The requested page is not part of agent-404. These are the closest product destinations we can
						verify.
					</p>
					<div className={styles.actions}>
						{suggestions.map((suggestion) => (
							<Link key={suggestion.url} href={new URL(suggestion.url).pathname}>
								{suggestion.title}
							</Link>
						))}
					</div>
				</div>
				<div className={styles.trace} data-ui aria-label="Recovery trace">
					<div><span>✓</span><strong>404 request</strong><code>{pathname}</code></div>
					<div>
						<span>●</span>
						<strong>Matcher</strong>
						<code>{matched ? "suggestions attached" : "no indexed match — verified destinations"}</code>
					</div>
					<div><span>●</span><strong>Link / JSON-LD</strong><code>attached</code></div>
					<div>
						<span>→</span>
						<strong>Destination</strong>
						<code>{new URL(suggestions[0].url).pathname}</code>
					</div>
				</div>
			</section>
		</main>
	);
}
