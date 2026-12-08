// Local workerd only. Run after npm run build:workers from a credential-free checkout.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { issueSessionCookie } from "../src/auth/otp.ts";

const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
await new Promise((resolve) => listener.close(resolve));
const origin = `https://127.0.0.1:${port}`;
const returnTo = "/dashboard/fixture.example/installation?range=7d&check=yes";
const sessionSecret = "dummy-session-secret-for-local-workerd-only";
const vars = ".dev.vars";
const env = { PATH: process.env.PATH, HOME: process.env.HOME, CI: "1", WRANGLER_SEND_METRICS: "false" };

// This process only makes requests to the local Wrangler self-signed HTTPS server.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
function request(path, init) {
	return fetch(`${origin}${path}`, { ...init, redirect: "manual", signal: AbortSignal.timeout(5000) });
}

async function preview(checks) {
	const server = spawn("npm", ["run", "preview:workers", "--", "--ip", "127.0.0.1", "--port", String(port), "--local-protocol", "https"], {
		env, detached: true, stdio: ["ignore", "pipe", "pipe"],
	});
	const closed = once(server, "close");
	let output = "";
	server.stdout.on("data", (chunk) => { output += chunk; });
	server.stderr.on("data", (chunk) => { output += chunk; });
	try {
		for (let i = 0; i < 80 && server.exitCode === null; i++) {
			const health = await request("/api/health").catch(() => null);
			if (health?.ok) {
				assert.deepEqual(await health.json(), { status: "ok" });
				await checks();
				return;
			}
			await delay(200);
		}
		assert.fail("Local workerd did not become ready");
	} catch (error) {
		console.error(output);
		throw error;
	} finally {
		if (server.exitCode === null && server.signalCode === null) process.kill(-server.pid, "SIGTERM");
		await closed;
	}
}

// Refuse to overwrite existing local secrets. Even the unconfigured run uses
// an empty .dev.vars so Wrangler does not fall back to dotenv files.
await writeFile(vars, "", { flag: "wx", mode: 0o600 });
try {
	await preview(async () => {
		const home = await request("/");
		assert.equal(home.status, 200);
		assert.match(await home.text(), /agent-404/);
		const script = await request("/agent-404.min.js");
		assert.equal(script.status, 200);
		assert.match(script.headers.get("content-type"), /javascript/);
		assert.equal(script.headers.get("cache-control"), "public, max-age=300");
		assert.equal(script.headers.get("x-content-type-options"), "nosniff");
		assert.equal(script.headers.get("x-frame-options"), "DENY");
		assert.match(await script.text(), /data-api-base/);
		const fixtureOrigin = "https://fixture.example";
		const preflight = await request("/api/suggest", { method: "OPTIONS", headers: {
			Origin: fixtureOrigin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,x-api-key",
		} });
		assert.equal(preflight.status, 204);
		assert.equal(preflight.headers.get("access-control-allow-origin"), fixtureOrigin);
		assert.equal(preflight.headers.get("location"), null);
		const dashboard = await request(returnTo);
		assert.equal(dashboard.status, 503);
		assert.match(await dashboard.text(), /dashboard is temporarily unavailable/);
		const api = await request("/api/sites", { headers: { Origin: fixtureOrigin } });
		assert.equal(api.status, 503);
		assert.equal(api.headers.get("access-control-allow-origin"), fixtureOrigin);
		assert.deepEqual(await api.json(), { error: "Service is not configured" });
		assert.equal((await request("/auth/login")).status, 503);
		assert.equal((await request("/missing-fixture-route")).status, 404);
	});
	console.log("Unconfigured workerd: homepage, health, asset headers, CORS, 503s and 404 passed");

	await writeFile(vars, [
		"DATABASE_URL=postgresql://dummy:dummy@database.invalid/dummy",
		"AUTH0_DOMAIN=tenant.invalid",
		"AUTH0_CLIENT_ID=dummy",
		"AUTH0_CLIENT_SECRET=dummy",
		`AUTH0_SESSION_ENCRYPTION_KEY=${sessionSecret}`,
		`APP_BASE_URL=${origin}`,
		"BASE_URL=https://legacy.invalid",
		"CRON_SECRET=dummy",
	].join("\n"));
	await preview(async () => {
		const signedOut = await request(returnTo);
		assert.equal(signedOut.status, 302);
		const loginUrl = new URL(signedOut.headers.get("location"), origin);
		assert.equal(loginUrl.origin, origin);
		assert.equal(loginUrl.pathname, "/auth/login");
		assert.equal(loginUrl.searchParams.get("return_to"), returnTo);
		const login = await request(loginUrl.pathname + loginUrl.search);
		assert.equal(login.status, 200);
		assert.match(await login.text(), /action="\/auth\/login\/code"/);
		const logout = await request("/auth/logout?return_to=%2Fdemo");
		assert.equal(logout.status, 302);
		const logoutUrl = new URL(logout.headers.get("location"));
		assert.equal(logoutUrl.origin, "https://tenant.invalid");
		assert.equal(logoutUrl.searchParams.get("returnTo"), `${origin}/demo`);
		const cleared = logout.headers.getSetCookie();
		assert.equal(cleared.length, 2);
		assert(cleared.every((cookie) => cookie.includes("Secure; Max-Age=0")));

		const eightDaysAgo = Math.floor(Date.now() / 1000) - 8 * 86400;
		const { value } = issueSessionCookie({ sub: "auth0|fixture", iss: "https://tenant.invalid" }, sessionSecret, eightDaysAgo);
		const mutation = (headers) => request("/api/sites", {
			method: "POST",
			headers: { Origin: origin, Cookie: `a404_session=${value}`, "Content-Type": "application/json", ...headers },
			body: JSON.stringify({ domain: "not a domain" }),
		});
		const validOrigin = await mutation();
		assert.equal(validOrigin.status, 400);
		assert.deepEqual(await validOrigin.json(), { error: "Invalid domain format" });
		const rolled = validOrigin.headers.get("set-cookie");
		assert.match(rolled, /^a404_session=.*; HttpOnly; SameSite=Lax; Secure; Max-Age=1209600$/);
		const claims = JSON.parse(Buffer.from(rolled.split(";")[0].split(".")[1], "base64url"));
		assert.equal(claims.login_at, eightDaysAgo);
		const spoofed = await mutation({ Origin: "http://other.example:9999", "X-Forwarded-Host": "other.example:9999", "X-Forwarded-Proto": "http", "X-Forwarded-Port": "9999" });
		const crossSite = await mutation({ "Sec-Fetch-Site": "cross-site" });
		for (const rejected of [spoofed, crossSite]) {
			assert.equal(rejected.status, 403);
			assert.deepEqual(await rejected.json(), { error: "Invalid request origin" });
			assert.equal(rejected.headers.get("set-cookie"), null);
		}
		assert.equal((await request("/api/cron")).status, 401);
	});
	console.log("Dummy bindings: Node proxy redirect/return_to, login, logout return, HTTPS owner origin, rolling cookie, spoof/cross-site rejection and cron 401 passed");
} finally {
	await rm(vars);
}
