// Run the built Worker with a deny-by-default outbound provider fixture.
import assert from "node:assert/strict";
import { join } from "node:path";
import { getPlatformProxy, unstable_startWorker } from "wrangler";
import { hashOtp, readSessionCookie } from "../src/auth/otp.ts";

export async function testD1Otp({ config, vars, state, origin, returnTo }) {
	const [{ binding }] = config.d1_databases;
	const deliveries = [];
	const lookups = [];
	const unexpected = [];
	let slowDelivery;
	let rejectedDelivery;
	let runtime;
	let platform;

	async function outbound(request) {
		const url = new URL(request.url);
		if (url.href === "https://api.resend.com/emails" && request.method === "POST") {
			assert.equal(request.headers.get("authorization"), "Bearer dummy");
			const { to: [email], text } = await request.json();
			const [, code] = text.match(/\b(\d{6})\b/);
			deliveries.push({ email, code });
			if (slowDelivery?.email === email) {
				const { started, result } = slowDelivery;
				slowDelivery = undefined;
				started.resolve();
				return result.promise;
			}
			if (rejectedDelivery === email) return Response.json({ message: "fixture failure" }, { status: 502 });
			return Response.json({ id: "fixture-delivery" });
		}
		if (url.href === "https://tenant.invalid/oauth/token" && request.method === "POST") {
			const form = new URLSearchParams(await request.text());
			assert.equal(form.get("audience"), "https://tenant.invalid/api/v2/");
			return Response.json({ access_token: "fixture-token" });
		}
		if (url.origin === "https://tenant.invalid" && url.pathname === "/api/v2/users-by-email" && request.method === "GET") {
			assert.equal(request.headers.get("authorization"), "Bearer fixture-token");
			const email = url.searchParams.get("email");
			lookups.push(email);
			if (email === "auth-error@example.test") return Response.json({}, { status: 503 });
			return Response.json([{ user_id: "auth0|fixture", email, email_verified: true, identities: [{ connection: "email" }] }]);
		}
		unexpected.push(`${request.method} ${url.href}`);
		return new Response(null, { status: 500 });
	}

	async function start() {
		runtime = await unstable_startWorker({
			config: "wrangler.jsonc",
			sendMetrics: false,
			bindings: Object.fromEntries(Object.entries(vars).map(([key, value]) => [key, { type: "plain_text", value }])),
			dev: {
				remote: false, watch: false, inspector: false, generateTypes: false, persist: state,
				server: { hostname: "127.0.0.1", port: Number(new URL(origin).port), secure: true },
				outboundService: outbound,
			},
		});
		await runtime.ready;
		platform = await getPlatformProxy({ configPath: "wrangler.jsonc", envFiles: [], remoteBindings: false, persist: { path: join(state, "v3") } });
		return platform.env[binding];
	}
	async function stop() {
		await platform?.dispose();
		await runtime?.dispose();
	}
	const request = (path, init) => fetch(`${origin}${path}`, { ...init, redirect: "manual", signal: AbortSignal.timeout(8000) });
	const post = (action, email, code = "", headers = {}) => request(`/auth/login/${action}`, {
		method: "POST",
		headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded", ...headers },
		body: new URLSearchParams({ email, code, return_to: returnTo }).toString(),
	});
	const lastCode = (email) => deliveries.findLast((item) => item.email === email)?.code;
	const noSession = (response) => assert.equal(response.headers.get("set-cookie"), null);

	let db;
	const challenge = (email) => db.prepare("SELECT * FROM login_otp WHERE email = ?").bind(email).first();
	const ageIssue = (email) => db.prepare("UPDATE login_otp SET created_at = created_at - 31000 WHERE email = ?").bind(email).run();
	const issue = (email) => post("code", email);
	const verify = (email, code = lastCode(email), headers) => post("verify", email, code, headers);
	try {
		db = await start();
		assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM d1_migrations WHERE name = ?").bind("0001_login_otp.sql").first()).n, 1);
		assert((await db.prepare("EXPLAIN QUERY PLAN SELECT email FROM login_otp WHERE expires_at <= ? ORDER BY expires_at, email LIMIT 25").bind(Date.now()).all())
			.results.some(({ detail }) => detail.includes("login_otp_expires_idx")));
		await assert.rejects(db.batch([
			db.prepare("INSERT INTO login_otp VALUES ('rollback@example.test', 'generation', 'digest', 2, 0, 1)"),
			db.prepare("UPDATE login_otp SET attempts = 6 WHERE email = 'rollback@example.test'"),
		]));
		assert.equal(await challenge("rollback@example.test"), null);

		const email = "user@example.test";
		const responses = await Promise.all([issue(" USER@EXAMPLE.TEST "), issue(email), post("resend", email)]);
		assert(responses.every(({ status }) => status === 200));
		assert.equal((await Promise.all(responses.map((response) => response.text()))).filter((text) => /Please wait/.test(text)).length, 2);
		assert.equal(deliveries.filter((item) => item.email === email).length, 1);
		const pending = await challenge(email);
		assert.equal(pending.code_hash, hashOtp(lastCode(email)));
		assert.equal(pending.expires_at - pending.created_at, 300_000);
		assert.equal(pending.attempts, 0);
		const alias = "u.ser+tag@example.test";
		assert.equal((await issue(alias)).status, 200);
		assert(await challenge(alias));
		assert.equal((await challenge(email)).generation, pending.generation);

		await stop();
		db = await start();
		assert.equal((await challenge(email)).generation, pending.generation);
		for (const headers of [
			{ Origin: "http://other.example:9999", "X-Forwarded-Host": "other.example:9999", "X-Forwarded-Proto": "http", "X-Forwarded-Port": "9999" },
			{ "Sec-Fetch-Site": "cross-site" },
		]) {
			const rejected = await verify(email, lastCode(email), headers);
			assert.equal(rejected.status, 403);
			noSession(rejected);
		}
		assert.deepEqual(await challenge(email), pending);
		const concurrent = await Promise.all([verify(email), verify("USER@example.test", lastCode(email))]);
		const winner = concurrent.find((response) => response.status === 302);
		assert(winner);
		const loser = concurrent.find((response) => response !== winner);
		assert.equal(loser.status, 200);
		assert.match(await loser.text(), /already used/);
		assert.equal(winner.headers.get("location"), returnTo);
		assert.equal(concurrent.filter((response) => response.headers.has("set-cookie")).length, 1);
		const session = winner.headers.getSetCookie();
		assert.equal(session.length, 1);
		assert.match(session[0], /^a404_session=.*; HttpOnly; SameSite=Lax; Secure; Max-Age=1209600$/);
		const headers = { Cookie: session[0].split(";")[0] };
		const parsed = readSessionCookie(new Request(origin, { headers }), vars.AUTH0_SESSION_ENCRYPTION_KEY);
		assert.equal(parsed.claims.sub, "auth0|fixture");
		assert.equal(parsed.claims.email, email);
		assert.equal((await request("/auth/login", { headers })).headers.get("location"), "/dashboard");
		// The dashboard and report pages are served from D1 now. An unknown domain
		// renders the page's own empty state instead of the old milestone 503.
		assert.equal((await request(returnTo, { headers })).status, 200);
		assert.equal((await request("/api/sites", { headers })).status, 404); // T2 serves site routes; GET without an id is not an endpoint
		assert.notEqual((await request("/report/fixture", { headers })).status, 503);
		assert.equal((await request("/api/funnel/install-cta", {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ domain: "cta-fixture.example" }),
		})).status, 200);
		let cta;
		for (let i = 0; i < 40 && !cta; i++) {
			cta = await db.prepare("SELECT id FROM funnel_events WHERE step = ? AND domain = ?")
				.bind("install_cta_clicked", "cta-fixture.example").first();
			if (!cta) await new Promise((resolve) => setTimeout(resolve, 50));
		}
		assert(cta, "install CTA must persist after the response");
		assert.deepEqual(lookups, [email]);
		assert.equal(await challenge(email), null);

		const wrong = lastCode(alias) === "111111" ? "222222" : "111111";
		for (const response of await Promise.all(Array.from({ length: 8 }, () => verify(alias, wrong)))) noSession(response);
		assert.equal((await challenge(alias)).attempts, 5);
		const capped = await verify(alias);
		noSession(capped);
		assert.match(await capped.text(), /Too many incorrect attempts/);
		assert.match(await (await post("resend", alias)).text(), /Please wait/);
		await ageIssue(alias);
		await post("resend", alias);
		assert.equal((await challenge(alias)).attempts, 0);
		assert.equal(deliveries.filter((item) => item.email === alias).length, 2);

		const expired = "expired@example.test";
		await issue(expired);
		await db.prepare("UPDATE login_otp SET expires_at = 1, created_at = 0 WHERE email = ?").bind(expired).run();
		const stale = await verify(expired);
		noSession(stale);
		assert.match(await stale.text(), /expired/);
		// 26 expired rows: prove one issue only prunes the bounded oldest 25.
		await db.prepare(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<25)
			INSERT INTO login_otp SELECT 'old-'||n||'@example.test', 'fixture', 'digest', 1, 0, 0 FROM rows`).run();
		const failure = "failure@example.test";
		rejectedDelivery = failure;
		assert.match(await (await issue(failure)).text(), /email your code/);
		assert.equal(await challenge(failure), null);
		assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM login_otp WHERE expires_at = 1").first()).n, 1);
		rejectedDelivery = undefined;
		assert.equal((await issue(failure)).status, 200);
		assert(await challenge(failure));

		const late = "late@example.test";
		const started = Promise.withResolvers();
		const result = Promise.withResolvers();
		slowDelivery = { email: late, started, result };
		const inFlight = issue(late);
		try {
			await Promise.race([started.promise, inFlight.then(() => assert.fail("issue did not reach Resend fixture"))]);
			const old = await challenge(late);
			await ageIssue(late);
			assert.equal((await post("resend", late)).status, 200);
			const newer = await challenge(late);
			assert.notEqual(old.generation, newer.generation);
			result.resolve(Response.json({ message: "late failure" }, { status: 502 }));
			assert.match(await (await inFlight).text(), /email your code/);
			assert.deepEqual(await challenge(late), newer);
			assert.equal((await verify(late)).status, 302);
		} finally {
			result.resolve(new Response(null, { status: 500 }));
			await inFlight;
		}

		const authError = "auth-error@example.test";
		await issue(authError);
		noSession(await verify(authError));
		noSession(await verify(authError));
		assert.deepEqual(lookups, [email, late, authError]);
		assert.equal(await challenge(authError), null);
		await db.prepare("DROP TABLE login_otp").run();
		const storageError = await verify(failure);
		assert.equal(storageError.status, 502);
		noSession(storageError);
		assert.deepEqual(lookups, [email, late, authError]);
		assert.deepEqual(unexpected, []);
	} finally {
		await stop();
	}
	console.log("Built Worker D1 OTP: ledger, rollback, indexed bounded purge, concurrent issue/consume, alias scope, cooldown/reissue, restart, origin, cap/expired, generation-safe delivery failure, Auth0/storage failure passed");
}
