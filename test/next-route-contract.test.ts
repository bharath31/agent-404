import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { issueSessionCookie, sessionCookieString } from "../src/auth/otp";
import { requestOwner, requireSameOrigin } from "../src/lib/http/auth";
import { handleApiRequest } from "../src/lib/http/api-handler";
import { proxy } from "../src/proxy";
import { loginPage, logout } from "../src/lib/auth/login-handler";
import { renderAdminMetrics } from "../src/lib/http/admin-view";
import { getOtpChallengeStore, getStorage, resolveStorage } from "../src/lib/http/storage";
import { MemoryOtpStore, PostgresOtpStore } from "../src/storage/otp";
import type { PostgresStorage } from "../src/storage/postgres";
import type { SiteRecord } from "../src/types";

const authEnv = [
	"AUTH0_DOMAIN",
	"AUTH0_CLIENT_ID",
	"AUTH0_CLIENT_SECRET",
	"AUTH0_SESSION_ENCRYPTION_KEY",
] as const;

const site: SiteRecord = {
	id: "site_1",
	domain: "example.com",
	apiKey: "key_secret",
	publicKey: "pk_public",
	verifiedAt: "2026-01-01T00:00:00.000Z",
	verificationToken: "vf_token",
	reclaimToken: null,
	reclaimRequestedAt: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	ownerSub: "auth0|owner",
};

function configureAuth(): string {
	process.env.AUTH0_DOMAIN = "tenant.example.auth0.com";
	process.env.AUTH0_CLIENT_ID = "client";
	process.env.AUTH0_CLIENT_SECRET = "secret";
	process.env.AUTH0_SESSION_ENCRYPTION_KEY = "a".repeat(32);
	const session = issueSessionCookie(
		{ sub: "auth0|owner", email: "owner@example.com", iss: "https://tenant.example.auth0.com" },
		process.env.AUTH0_SESSION_ENCRYPTION_KEY,
	);
	return sessionCookieString(session.value, session.maxAge).split(";")[0];
}

afterEach(() => {
	for (const key of authEnv) delete process.env[key];
	delete process.env.DATABASE_URL;
	delete process.env.POSTGRES_URL;
	delete process.env.CRON_SECRET;
});

describe("Next Route Handler contracts", () => {
	it("rejects unauthorized cron before storage and selects only verified due sites", async () => {
		process.env.CRON_SECRET = "cron-secret";
		const query = vi.fn(async (sql: string) => ({ rows: sql.includes("COUNT(*)::int AS n") ? [{ n: 0 }] : [], rowCount: 0 }));
		const storage = {
			getSql: () => ({ query }),
			listSitesNeedingProbe: async () => [],
			getLiveInstallCount: async () => 0,
			getTotalSiteCount: async () => 0,
		} as unknown as PostgresStorage;
		for (const authorization of [undefined, "Bearer wrong"]) {
			const headers = authorization ? { authorization } : undefined;
			const response = await handleApiRequest(new Request("https://example.org/api/cron", { headers }), ["cron"], { storage });
			expect(response.status).toBe(401);
		}
		expect(query).not.toHaveBeenCalled();
		const response = await handleApiRequest(new Request("https://example.org/api/cron", {
			headers: { authorization: "Bearer cron-secret" },
		}), ["cron"], { storage });
		expect(response.status).toBe(200);
		const due = query.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("last_cron_at"));
		expect(due).toHaveLength(2);
		for (const sql of due) expect(sql).toMatch(/verified_at IS NOT NULL AND \(last_cron_at IS NULL OR/);
	});
	it("preserves health JSON, CORS, and security headers", async () => {
		const request = new Request("https://agent404.bharath.sh/api/health", {
			headers: { Origin: "https://docs.example.com" },
		});
		const response = await handleApiRequest(request, ["health"]);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: "ok" });
		expect(response.headers.get("access-control-allow-origin")).toBe("https://docs.example.com");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("x-frame-options")).toBe("DENY");
	});

	it("answers preflight without requiring database configuration", async () => {
		const request = new Request("https://agent404.bharath.sh/api/suggest", {
			method: "OPTIONS",
			headers: { Origin: "https://customer.example" },
		});
		const response = await handleApiRequest(request, ["suggest"]);
		expect(response.status).toBe(204);
		expect(response.headers.get("access-control-allow-methods")).toContain("POST");
		expect(response.headers.get("access-control-max-age")).toBe("86400");
	});

	it("returns a controlled 503 when storage is missing", async () => {
		const response = await handleApiRequest(
			new Request("https://agent404.bharath.sh/api/suggest?url=/dead"),
			["suggest"],
		);
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "Service is not configured" });
	});

	it("preserves secret/public API-key modes before running endpoint work", async () => {
		const storage = {
			getSiteByKey: async (key: string) => key === site.apiKey
				? { site, keyType: "secret" as const }
				: key === site.publicKey ? { site, keyType: "public" as const } : null,
		} as unknown as PostgresStorage;
		const missing = await handleApiRequest(new Request("https://agent404.bharath.sh/api/register", { method: "POST" }), ["register"], { storage });
		expect(missing.status).toBe(401);
		expect(await missing.json()).toEqual({ error: "Missing x-api-key header" });
		const publicWrite = await handleApiRequest(new Request("https://agent404.bharath.sh/api/register", {
			method: "POST", headers: { "x-api-key": site.publicKey },
		}), ["register"], { storage });
		expect(publicWrite.status).toBe(403);
		expect(await publicWrite.json()).toEqual({ error: "Public key cannot write. Use the secret key on the server, not in page HTML." });
		const browserSecret = await handleApiRequest(new Request("https://agent404.bharath.sh/api/register", {
			method: "POST", headers: { "x-api-key": site.apiKey, Origin: "https://example.com" },
		}), ["register"], { storage });
		expect(browserSecret.status).toBe(403);
		const crossDomainPublic = await handleApiRequest(new Request("https://agent404.bharath.sh/api/suggest?url=/dead", {
			headers: { "x-api-key": site.publicKey, Origin: "https://attacker.example" },
		}), ["suggest"], { storage });
		expect(crossDomainPublic.status).toBe(403);
	});

	it("flattens rotation results and maps overlap to 409", async () => {
		const cookie = configureAuth();
		const rotatedAt = "2026-08-22T12:00:00.000Z";
		const previousKeyExpiresAt = "2026-08-23T12:00:00.000Z";
		let overlap = false;
		const storage = {
			getSite: async () => site,
			rotateSiteKey: async () => overlap
				? { ok: false as const, reason: "overlap_active" as const, retryAt: previousKeyExpiresAt }
				: { ok: true as const, result: { siteId: site.id, kind: "secret" as const, key: "key_rotated", previousKeyExpiresAt, rotatedAt } },
		} as unknown as PostgresStorage;
		const makeRequest = () => new Request(`https://agent404.bharath.sh/api/sites/${site.id}/keys/secret/rotate`, {
			method: "POST", headers: { Cookie: cookie, Origin: "https://agent404.bharath.sh" },
		});
		const success = await handleApiRequest(makeRequest(), ["sites", site.id, "keys", "secret", "rotate"], { storage });
		expect(success.status).toBe(201);
		expect(await success.json()).toEqual({ siteId: site.id, kind: "secret", key: "key_rotated", previousKeyExpiresAt, rotatedAt });
		overlap = true;
		const conflict = await handleApiRequest(makeRequest(), ["sites", site.id, "keys", "secret", "rotate"], { storage });
		expect(conflict.status).toBe(409);
		expect(await conflict.json()).toMatchObject({ code: "rotation_overlap_active", retryAt: previousKeyExpiresAt });
	});

	it("requires the exact normalized domain before hard deletion", async () => {
		const cookie = configureAuth();
		let deleted = false;
		const storage = {
			getSite: async () => site,
			deleteOwnedSite: async () => { deleted = true; return true; },
		} as unknown as PostgresStorage;
		const call = (domain: string) => handleApiRequest(new Request(`https://agent404.bharath.sh/api/sites/${site.id}`, {
			method: "DELETE",
			headers: { Cookie: cookie, Origin: "https://agent404.bharath.sh", "Content-Type": "application/json" },
			body: JSON.stringify({ domain }),
		}), ["sites", site.id], { storage });
		const mismatch = await call("EXAMPLE.com");
		expect(mismatch.status).toBe(400);
		expect(deleted).toBe(false);
		const success = await call("example.com");
		expect(success.status).toBe(200);
		expect(deleted).toBe(true);
	});

	it("never repeats the secret key for an already-owned site", async () => {
		const cookie = configureAuth();
		const storage = {
			getSiteByDomain: async () => site,
		} as unknown as PostgresStorage;
		const response = await handleApiRequest(new Request("https://agent404.bharath.sh/api/sites", {
			method: "POST",
			headers: { Cookie: cookie, Origin: "https://agent404.bharath.sh", "Content-Type": "application/json" },
			body: JSON.stringify({ domain: site.domain }),
		}), ["sites"], { storage });
		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.publicKey).toBe(site.publicKey);
		expect(payload).not.toHaveProperty("apiKey");
	});
});

describe("Next owner session boundary", () => {
	it("recognizes the existing a404_session format", () => {
		process.env.AUTH0_DOMAIN = "tenant.example.auth0.com";
		process.env.AUTH0_CLIENT_ID = "client";
		process.env.AUTH0_CLIENT_SECRET = "secret";
		process.env.AUTH0_SESSION_ENCRYPTION_KEY = "a".repeat(32);
		const cookie = issueSessionCookie(
			{ sub: "auth0|owner", email: "owner@example.com", iss: "https://tenant.example.auth0.com" },
			process.env.AUTH0_SESSION_ENCRYPTION_KEY,
		);
		const request = new Request("https://agent404.bharath.sh/api/sites", {
			headers: { Cookie: sessionCookieString(cookie.value, cookie.maxAge).split(";")[0] },
		});
		const owner = requestOwner(request);
		expect(owner).not.toBeInstanceOf(Response);
		if (!(owner instanceof Response)) {
			expect(owner.ownerSub).toBe("auth0|owner");
			expect(owner.email).toBe("owner@example.com");
		}
	});

	it("rejects cross-origin cookie mutations", async () => {
		const response = requireSameOrigin(new Request("https://agent404.bharath.sh/api/sites", {
			method: "POST",
			headers: { Origin: "https://attacker.example", Host: "agent404.bharath.sh" },
		}));
		expect(response?.status).toBe(403);
		expect(await response?.json()).toEqual({ error: "Invalid request origin" });
	});
});

describe("branded auth and operator documents", () => {
	it("renders the email login state with accessible product-native markup", async () => {
		process.env.AUTH0_DOMAIN = "tenant.example.auth0.com";
		process.env.AUTH0_CLIENT_ID = "client";
		process.env.AUTH0_CLIENT_SECRET = "secret";
		process.env.AUTH0_SESSION_ENCRYPTION_KEY = "a".repeat(32);
		const response = await loginPage(new Request("https://agent404.bharath.sh/auth/login?return_to=%2Fdashboard"));
		const body = await response.text();
		expect(response.status).toBe(200);
		expect(body).toContain('action="/auth/login/code"');
		expect(body.toLowerCase()).toContain('autocomplete="email"');
		expect(body).toContain("#fafafa");
		expect(body).toContain("prefers-color-scheme:dark");
	});

	it("clears both current and compatibility sessions on logout", () => {
		const response = logout(new Request("https://agent404.bharath.sh/auth/logout"));
		const setCookie = response.headers.get("set-cookie") || "";
		expect(response.status).toBe(302);
		expect(setCookie).toContain("a404_session=");
		expect(setCookie).toContain("appSession=");
	});

	it("uses the configured instance origin for the Auth0 logout return, not request headers", () => {
		configureAuth();
		vi.stubEnv("APP_BASE_URL", "https://instance.example");
		vi.stubEnv("BASE_URL", "https://legacy.example");
		try {
			const response = logout(new Request("https://proxy.example/auth/logout?return_to=%2Fdemo", {
				headers: { "x-forwarded-host": "wrong.example" },
			}));
			const location = new URL(response.headers.get("location")!);
			expect(response.status).toBe(302);
			expect(location.origin).toBe("https://tenant.example.auth0.com");
			expect(location.searchParams.get("returnTo")).toBe("https://instance.example/demo");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("renders no-data operator metrics honestly", () => {
		const body = renderAdminMetrics({
			liveInstalls: 0,
			totalSites: 0,
			recoveryRate: null,
			overallFunnelConversion: null,
			precision: null,
		});
		expect(body).toContain("No data");
		expect(body).toContain("Not enough data to evaluate");
		expect(body).not.toContain(">0.0%<");
	});
});

describe("Next storage selection", () => {
	it("uses the Postgres URL alias with the same precedence as before", () => {
		expect(getStorage()).toBeNull();
		expect(getOtpChallengeStore()).toBeNull();
		process.env.POSTGRES_URL = "postgresql://fixture:fixture@alias.example/db";
		expect(resolveStorage()).toEqual({ kind: "postgres", url: process.env.POSTGRES_URL });
		expect(getStorage()).not.toBeNull();
		expect(getOtpChallengeStore()).toBeInstanceOf(PostgresOtpStore);
		process.env.DATABASE_URL = "postgresql://fixture:fixture@primary.example/db";
		expect(resolveStorage()).toEqual({ kind: "postgres", url: process.env.DATABASE_URL });
	});

	it("does not let stale memory challenge mutations invalidate a replacement", async () => {
		vi.useFakeTimers();
		try {
			const store = new MemoryOtpStore();
			const email = "fixture@example.test";
			const [old] = await Promise.all([store.issueChallenge(email, "digest"), store.issueChallenge(email, "digest")]);
			expect(old).not.toBeNull();
			expect(await store.issueChallenge(email, "digest")).toBeNull();
			vi.advanceTimersByTime(30_000);
			const current = await store.issueChallenge(email, "digest");
			expect(current).not.toBeNull();
			expect(current).not.toBe(old);
			await store.clearChallenge(email, old!);
			expect(await store.recordChallengeFailure(email, old!)).toBeNull();
			expect(await store.consumeChallenge(email, old!)).toBe(false);
			expect(await store.readChallenge(email)).toMatchObject({ generation: current, attempts: 0 });
			expect(await Promise.all([store.consumeChallenge(email, current!), store.consumeChallenge(email, current!)])).toEqual([true, false]);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("Next dashboard proxy", () => {
	it("returns a controlled page when database configuration is absent", () => {
		const response = proxy(new NextRequest("https://agent404.bharath.sh/dashboard"));
		expect(response.status).toBe(503);
		expect(response.headers.get("content-type")).toContain("text/html");
	});

	it("keeps CORS on controlled API configuration errors", async () => {
		const response = proxy(new NextRequest("https://agent404.bharath.sh/api/suggest?url=/dead", {
			headers: { Origin: "https://customer.example" },
		}));
		expect(response.status).toBe(503);
		expect(response.headers.get("access-control-allow-origin")).toBe("https://customer.example");
		expect(await response.json()).toEqual({ error: "Service is not configured" });
	});

	it("redirects signed-out dashboard requests to branded login", () => {
		process.env.DATABASE_URL = "postgres://configured.example/db";
		process.env.AUTH0_DOMAIN = "tenant.example.auth0.com";
		process.env.AUTH0_CLIENT_ID = "client";
		process.env.AUTH0_CLIENT_SECRET = "secret";
		process.env.AUTH0_SESSION_ENCRYPTION_KEY = "a".repeat(32);
		const response = proxy(new NextRequest("https://agent404.bharath.sh/dashboard/example.com/activity?range=7d"));
		expect(response.status).toBe(302);
		const location = new URL(response.headers.get("location")!);
		expect(location.pathname).toBe("/auth/login");
		expect(location.searchParams.get("return_to")).toBe("/dashboard/example.com/activity?range=7d");
	});

	it("rolls an authenticated cookie without moving the absolute login cap", () => {
		process.env.DATABASE_URL = "postgres://configured.example/db";
		process.env.AUTH0_DOMAIN = "tenant.example.auth0.com";
		process.env.AUTH0_CLIENT_ID = "client";
		process.env.AUTH0_CLIENT_SECRET = "secret";
		process.env.AUTH0_SESSION_ENCRYPTION_KEY = "a".repeat(32);
		const eightDaysAgo = Math.floor(Date.now() / 1000) - 8 * 86400;
		const cookie = issueSessionCookie(
			{ sub: "auth0|owner", iss: "https://tenant.example.auth0.com" },
			process.env.AUTH0_SESSION_ENCRYPTION_KEY,
			eightDaysAgo,
		);
		const response = proxy(new NextRequest("https://agent404.bharath.sh/dashboard", {
			headers: { Cookie: sessionCookieString(cookie.value, cookie.maxAge).split(";")[0] },
		}));
		expect(response.status).toBe(200);
		expect(response.headers.get("set-cookie")).toContain("a404_session=");
	});
});

// A bound Worker must serve the dashboard and report pages. These regressions
// guard the readiness gate: it previously rejected every D1 request after the
// storage migration completed, so a signed-in owner saw "Service unavailable".
describe("Next dashboard proxy on a bound D1 Worker", () => {
	const fakeDb = { prepare: () => { throw new Error("not queried by the proxy"); } };
	const withBoundD1 = (bound: boolean) => {
		vi.doMock("@opennextjs/cloudflare", () => ({
			getCloudflareContext: () => ({ env: bound ? { APP_DB: fakeDb } : {} }),
		}));
	};
	const authVars = () => {
		process.env.AUTH0_DOMAIN = "tenant.example.auth0.com";
		process.env.AUTH0_CLIENT_ID = "client";
		process.env.AUTH0_CLIENT_SECRET = "secret";
		process.env.AUTH0_SESSION_ENCRYPTION_KEY = "a".repeat(32);
	};
	const cookie = () => {
		const issued = issueSessionCookie(
			{ sub: "auth0|owner", iss: "https://tenant.example.auth0.com" },
			process.env.AUTH0_SESSION_ENCRYPTION_KEY!,
		);
		return sessionCookieString(issued.value, issued.maxAge).split(";")[0];
	};

	afterEach(() => {
		vi.doUnmock("@opennextjs/cloudflare");
		vi.resetModules();
	});

	it("serves a signed-in dashboard instead of returning the stale 503", async () => {
		withBoundD1(true);
		authVars();
		vi.resetModules();
		const { proxy: boundProxy } = await import("../src/proxy");
		const response = boundProxy(new NextRequest("https://agent404.bharath.sh/dashboard", {
			headers: { Cookie: cookie() },
		}));
		expect(response.status).toBe(200);
	});

	it("serves report permalinks on D1", async () => {
		withBoundD1(true);
		authVars();
		vi.resetModules();
		const { proxy: boundProxy } = await import("../src/proxy");
		const response = boundProxy(new NextRequest("https://agent404.bharath.sh/report/abc"));
		expect(response.status).not.toBe(503);
	});

	it("still fails closed when the Worker has no D1 binding", async () => {
		withBoundD1(false);
		authVars();
		vi.resetModules();
		const { proxy: unboundProxy } = await import("../src/proxy");
		const response = unboundProxy(new NextRequest("https://agent404.bharath.sh/dashboard", {
			headers: { Cookie: cookie() },
		}));
		expect(response.status).toBe(503);
	});
});
