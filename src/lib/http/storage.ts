import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getDatabaseUrl } from "../../config";
import { D1OtpStore, type D1OtpDatabase } from "../../storage/d1-otp";
import { PostgresOtpStore } from "../../storage/otp";
import type { OtpChallengeStore } from "../../storage/otp-challenge";
import { PostgresStorage } from "../../storage/postgres";

declare global {
	interface CloudflareEnv {
		APP_DB?: D1OtpDatabase;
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

/** Only sign-in is ported to D1. Fail closed on all other persistence until
 * the D1 app adapter exists; no mixed backend and no fabricated results. */
export function getStorage(): PostgresStorage | null {
	const target = resolveStorage();
	return target?.kind === "postgres" ? new PostgresStorage(target.url) : null;
}
