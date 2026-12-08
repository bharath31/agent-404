import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getDatabaseUrl } from "../../config";
import { D1OtpStore } from "../../storage/d1-otp";
import { D1Storage } from "../../storage/d1-sites";
import type { D1Database } from "../../storage/d1-types";
import type { OtpChallengeStore } from "../../storage/otp-challenge";
import { PostgresOtpStore } from "../../storage/otp";
import type { StorageAdapter } from "../../storage/interface";
import { PostgresStorage } from "../../storage/postgres";

declare global {
	interface CloudflareEnv {
		APP_DB?: D1Database;
	}
}

/** Server-side only. Resolve per request, never at module load or build time. */
export function resolveStorage() {
	let workerEnv: CloudflareEnv | undefined;
	try {
		workerEnv = getCloudflareContext().env;
	} catch (error) {
		// Plain Next has no OpenNext context. A Worker without context must not
		// try a stale DATABASE_URL/POSTGRES_URL. No database calls are caught here.
		if (globalThis.navigator?.userAgent === "Cloudflare-Workers") {
			console.error("Unable to resolve Worker bindings", error);
			return { kind: "d1" as const, db: null };
		}
	}
	if (workerEnv) return { kind: "d1" as const, db: workerEnv.APP_DB ?? null };
	const url = getDatabaseUrl();
	return url ? { kind: "postgres" as const, url } : null;
}

export function getOtpChallengeStore(): OtpChallengeStore | null {
	const target = resolveStorage();
	if (!target) return null;
	if (target.kind === "postgres") return new PostgresOtpStore(target.url);
	return target.db ? new D1OtpStore(target.db) : null;
}

/** The request-scoped active app storage. On the Worker, a bound APP_DB serves
 * the ported site/owner/key/trust slice; not-yet-ported methods fail closed.
 * Plain Next/Vercel keeps the Postgres adapter. No mixed backend. */
export function getStorage(): StorageAdapter | null {
	const target = resolveStorage();
	if (!target) return null;
	if (target.kind === "postgres") return new PostgresStorage(target.url);
	return target.db ? new D1Storage(target.db) : null;
}
