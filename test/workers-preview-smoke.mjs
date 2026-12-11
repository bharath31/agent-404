// Local workerd only. Run after npm run build:workers from a credential-free checkout.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { unstable_readConfig } from "wrangler";
import { testD1Otp } from "./workers-d1-otp.mjs";
import { testD1Sites } from "./workers-d1-sites.mjs";
import { testD1Pages } from "./workers-d1-pages.mjs";
import { testD1Funnel } from "./workers-d1-funnel.mjs";
import { testD1Dashboard } from "./workers-d1-dashboard.mjs";
import { testD1Retention } from "./workers-d1-retention.mjs";
import { testD1Generation } from "./workers-d1-generation.mjs";
import { testD1Cron } from "./workers-d1-cron.mjs";

const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
await new Promise((resolve) => listener.close(resolve));
const origin = `https://127.0.0.1:${port}`;
const returnTo = "/dashboard/fixture.example/installation?range=7d&check=yes";
const config = unstable_readConfig({ config: "wrangler.jsonc" });
const varsFile = ".dev.vars";
// Refuse to overwrite credentials; the Wrangler subprocesses never load dotenv.
await writeFile(varsFile, "", { flag: "wx", mode: 0o600 });
const scratch = await mkdtemp(join(tmpdir(), "agent404-d1-"));
const noBinding = join(scratch, "wrangler.no-binding.json");
const state = join(scratch, "state");
const bundle = join(scratch, "bundle");
const env = { PATH: process.env.PATH, HOME: scratch, CI: "1", WRANGLER_SEND_METRICS: "false", CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false" };
const vars = {
	AUTH0_DOMAIN: "tenant.invalid",
	AUTH0_CLIENT_ID: "dummy",
	AUTH0_CLIENT_SECRET: "dummy",
	AUTH0_SESSION_ENCRYPTION_KEY: "dummy-session-secret-for-local-workerd-only",
	APP_BASE_URL: origin,
	BASE_URL: "https://legacy.invalid",
	RESEND_API_KEY: "dummy",
	RESEND_FROM: "agent-404 <otp@example.test>",
	CRON_SECRET: "dummy-cron-secret",
};

// This process only makes HTTP requests to local workerd; the provider fixture
// intercepts outbound workerd fetches rather than making any live API calls.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
function request(path, init) {
	return fetch(`${origin}${path}`, { ...init, redirect: "manual", signal: AbortSignal.timeout(8000) });
}

function wrangler(...args) {
	const result = spawnSync("./node_modules/.bin/wrangler", [...args, "--config", "wrangler.jsonc", "--env", ""], { env, encoding: "utf8" });
	const output = result.stdout + result.stderr;
	assert.equal(result.status, 0, `${args.join(" ")}\n${output}`);
	return output;
}

async function preview(configPath, checks) {
	const server = spawn("npm", ["run", "preview:workers", "--", "--config", configPath, "--ip", "127.0.0.1", "--port", String(port), "--local-protocol", "https", "--persist-to", state], {
		env, detached: true, stdio: ["ignore", "pipe", "pipe"],
	});
	const closed = once(server, "close");
	let output = "";
	server.stdout.on("data", (chunk) => { output += chunk; });
	server.stderr.on("data", (chunk) => { output += chunk; });
	try {
		for (let i = 0; i < 100 && server.exitCode === null; i++) {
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

try {
	await writeFile(noBinding, JSON.stringify({
		name: config.name,
		main: config.main,
		compatibility_date: config.compatibility_date,
		compatibility_flags: config.compatibility_flags,
		assets: { ...config.assets, directory: resolve(config.assets.directory) },
		vars: { ...vars, DATABASE_URL: "postgresql://dummy:dummy@database.invalid/dummy" },
	}));
	await preview(noBinding, async () => {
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
		const otp = await request("/auth/login/code", { method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ email: "user@example.test" }) });
		assert.equal(otp.status, 502);
		assert.equal(otp.headers.get("set-cookie"), null);
		assert.equal((await request("/missing-fixture-route")).status, 404);
	});
	console.log("No-binding Wrangler preview: stale Postgres URL ignored, health, asset headers, CORS, 503s and OTP fail-closed passed");

	const [{ database_name: name }] = config.d1_databases;
	const migrate = () => wrangler("d1", "migrations", "apply", name, "--local", "--persist-to", state);
	assert.match(migrate(), /0001_login_otp\.sql/);
	assert.match(migrate(), /No migrations to apply/);
	assert.match(wrangler("deploy", "--dry-run", "--outdir", bundle), /--dry-run: exiting now/);
	console.log("Wrangler: first local apply, second apply no-op, and ID-less packaging dry-run passed");

	await writeFile(varsFile, Object.entries(vars).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join("\n"));
	await preview("wrangler.jsonc", async () => {
		const signedOut = await request(returnTo);
		assert.equal(signedOut.status, 302);
		const loginUrl = new URL(signedOut.headers.get("location"), origin);
		assert.equal(loginUrl.origin, origin);
		assert.equal(loginUrl.pathname, "/auth/login");
		assert.equal(loginUrl.searchParams.get("return_to"), returnTo);
		const login = await request(loginUrl.pathname + loginUrl.search);
		assert.equal(login.status, 200);
		assert.match(await login.text(), /action="\/auth\/login\/code"/);
		const emptyChallenge = await request("/auth/login/verify", {
			method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ email: "user@example.test", code: "123456" }),
		});
		assert.equal(emptyChallenge.status, 200);
		assert.match(await emptyChallenge.text(), /already used/);
		const logout = await request("/auth/logout?return_to=%2Fdemo");
		assert.equal(logout.status, 302);
		const logoutUrl = new URL(logout.headers.get("location"));
		assert.equal(logoutUrl.origin, "https://tenant.invalid");
		assert.equal(logoutUrl.searchParams.get("returnTo"), `${origin}/demo`);
		const cleared = logout.headers.getSetCookie();
		assert.equal(cleared.length, 2);
		assert(cleared.every((cookie) => cookie.includes("Secure; Max-Age=0")));
		assert.equal((await request("/api/cron")).status, 401);
		assert.equal((await request("/api/cron", { headers: { Authorization: "Bearer wrong" } })).status, 401);
		assert.equal((await request("/api/cron", { headers: { Authorization: `Bearer ${vars.CRON_SECRET}` } })).status, 200);
	});
	console.log("Bound Wrangler preview: migrated APP_DB without Postgres URLs, Node proxy return_to, OTP lookup, logout and cron guard passed");

	await testD1Otp({ config, vars, state, origin, returnTo });
	await testD1Sites({ config, state });
	await testD1Pages({ config, state });
	await testD1Funnel({ config, state });
	await testD1Dashboard({ config, state });
	await testD1Generation({ config, state });
	await testD1Retention({ config, state });
	await testD1Cron({ config, state });
} finally {
	await rm(varsFile);
	await rm(scratch, { recursive: true, force: true });
}
