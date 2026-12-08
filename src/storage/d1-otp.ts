import { OTP_MAX_ATTEMPTS, OTP_TTL_MS } from "../auth/otp";
import { OTP_RESEND_COOLDOWN_MS, type OtpChallenge, type OtpChallengeStore } from "./otp-challenge";

/** The subset of the native D1 binding used by this adapter. */
interface D1Statement {
	bind(...values: (string | number | null)[]): D1Statement;
	first<T>(): Promise<T | null>;
	run(): Promise<{ success: boolean }>;
}

export interface D1OtpDatabase {
	prepare(sql: string): D1Statement;
	batch<T>(statements: D1Statement[]): Promise<{ success: boolean; results: T[] }[]>;
}

interface ChallengeRow {
	generation: string;
	code_hash: string;
	attempts: number;
	created_at: number;
	expires_at: number;
}

// Use the DB clock inside each guarded statement, not the clock at read time.
const NOW_MS = "CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER)";
const EXPIRED_PRUNE_LIMIT = 25;

export class D1OtpStore implements OtpChallengeStore {
	constructor(private readonly db: D1OtpDatabase) {}

	async issueChallenge(email: string, codeHash: string): Promise<string | null> {
		const generation = crypto.randomUUID();
		const [issued, pruned] = await this.db.batch<{ generation: string }>([
			this.db.prepare(`
				INSERT INTO login_otp (email, generation, code_hash, expires_at, created_at)
				VALUES (?, ?, ?, ${NOW_MS} + ?, ${NOW_MS})
				ON CONFLICT (email) DO UPDATE SET generation = excluded.generation,
					code_hash = excluded.code_hash, expires_at = excluded.expires_at,
					created_at = excluded.created_at, attempts = 0
				WHERE login_otp.created_at <= excluded.created_at - ?
				RETURNING generation
			`).bind(email, generation, codeHash, OTP_TTL_MS, OTP_RESEND_COOLDOWN_MS),
			this.db.prepare(`
				DELETE FROM login_otp WHERE email IN (
					SELECT email FROM login_otp WHERE expires_at <= ${NOW_MS}
					ORDER BY expires_at, email LIMIT ?
				)
			`).bind(EXPIRED_PRUNE_LIMIT),
		]);
		if (!issued.success || !pruned.success) throw new Error("D1 challenge issue failed");
		return issued.results[0]?.generation ?? null;
	}

	async readChallenge(email: string): Promise<OtpChallenge | null> {
		const row = await this.db.prepare(`
			SELECT generation, code_hash, attempts, created_at, expires_at FROM login_otp WHERE email = ?
		`).bind(email).first<ChallengeRow>();
		return row ? {
			generation: row.generation,
			codeHash: row.code_hash,
			attempts: row.attempts,
			createdAt: new Date(row.created_at),
			expiresAt: new Date(row.expires_at),
		} : null;
	}

	async recordChallengeFailure(email: string, generation: string): Promise<number | null> {
		const row = await this.db.prepare(`
			UPDATE login_otp SET attempts = attempts + 1
			WHERE email = ? AND generation = ? AND expires_at > ${NOW_MS} AND attempts < ?
			RETURNING attempts
		`).bind(email, generation, OTP_MAX_ATTEMPTS).first<{ attempts: number }>();
		return row?.attempts ?? null;
	}

	async consumeChallenge(email: string, generation: string): Promise<boolean> {
		const row = await this.db.prepare(`
			DELETE FROM login_otp
			WHERE email = ? AND generation = ? AND expires_at > ${NOW_MS} AND attempts < ?
			RETURNING generation
		`).bind(email, generation, OTP_MAX_ATTEMPTS).first<{ generation: string }>();
		return row !== null;
	}

	async clearChallenge(email: string, generation: string): Promise<void> {
		const result = await this.db.prepare(`
			DELETE FROM login_otp WHERE email = ? AND generation = ?
		`).bind(email, generation).run();
		if (!result.success) throw new Error("D1 challenge cleanup failed");
	}
}
