import openNextWorker from "./.open-next/worker.js";

// Used only when APP_BASE_URL is absent (e.g. a fresh deploy before vars are set).
const CANONICAL_ORIGIN = "https://agent404.bharath.sh";

const handler = {
	fetch(request, env, ctx) {
		// Next sees an unencrypted synthetic Node socket behind OpenNext. Pass the
		// actual Worker URL, not client-supplied forwarding headers, to Next.
		const url = new URL(request.url);
		const headers = new Headers(request.headers);
		headers.set("x-forwarded-host", url.host);
		headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
		headers.set("x-forwarded-port", url.port || (url.protocol === "https:" ? "443" : "80"));
		return openNextWorker.fetch(new Request(request, { headers }), env, ctx);
	},

	/**
	 * Cron Trigger entry point (see "triggers" in wrangler.jsonc). Calls the same
	 * bearer-protected maintenance endpoint an external scheduler would, so the
	 * cron contract and authorization path stay identical.
	 */
	async scheduled(_controller, env, ctx) {
		const secret = env.CRON_SECRET;
		if (!secret) {
			console.error("agent-404 cron: CRON_SECRET is not configured; skipping maintenance run");
			return;
		}

		const origin = env.APP_BASE_URL || CANONICAL_ORIGIN;
		const request = new Request(new URL("/api/cron", origin), {
			method: "GET",
			headers: { authorization: `Bearer ${secret}` },
		});

		try {
			const response = await handler.fetch(request, env, ctx);
			if (!response.ok) {
				console.error(`agent-404 cron: maintenance returned ${response.status}`);
				return;
			}
			const body = await response.json().catch(() => null);
			if (body) console.log("agent-404 cron: maintenance complete", JSON.stringify(body));
		} catch (error) {
			console.error("agent-404 cron: maintenance run failed", error);
		}
	},
};

export default handler;
