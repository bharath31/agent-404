/**
 * OTP persistence for the embedded sign-in flow.
 *
 * Codes are stored SHA-256 hashed (never plaintext) with a short TTL. The
 * store is Postgres-backed so pending codes survive serverless cold starts.
 */

import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { getDatabaseUrl } from "../config";
import { OTP_MAX_ATTEMPTS, OTP_TTL_MS } from "../auth/otp";
import { OTP_RESEND_COOLDOWN_MS, type OtpChallenge, type OtpChallengeStore } from "./otp-challenge";

export interface PendingOtp {
	codeHash: string;
	expiresAt: Date;
	attempts: number;
	createdAt: Date;
}

export interface OtpStore {
	saveOtp(email: string, codeHash: string, expiresAt: Date): Promise<void>;
	getOtp(email: string): Promise<PendingOtp | null>;
	incrementAttempts(email: string): Promise<number>;
	deleteOtp(email: string): Promise<void>;
}

type Sql = NeonQueryFunction<false, true>;

// Keep microseconds for old digest-only rows, which can still be verified
// after a Node upgrade. New rows additionally have a random generation.
const postgresGeneration = "extract(epoch from created_at)::text || ':' || code_hash";

export class PostgresOtpStore implements OtpStore, OtpChallengeStore {
	private sql: Sql;

	constructor(databaseUrl?: string) {
		this.sql = neon(databaseUrl || getDatabaseUrl(), { fullResults: true });
	}

	async saveOtp(email: string, codeHash: string, expiresAt: Date): Promise<void> {
		await this.sql`
			INSERT INTO login_otp (email, code_hash, expires_at)
			VALUES (${email}, ${codeHash}, ${expiresAt})
			ON CONFLICT (email) DO UPDATE SET
				code_hash = EXCLUDED.code_hash,
				attempts = 0,
				expires_at = EXCLUDED.expires_at,
				created_at = now()
		`;
	}

	async getOtp(email: string): Promise<PendingOtp | null> {
		const challenge = await this.readChallenge(email);
		if (!challenge) return null;
		const { codeHash, expiresAt, attempts, createdAt } = challenge;
		return { codeHash, expiresAt, attempts, createdAt };
	}

	async issueChallenge(email: string, codeHash: string): Promise<string | null> {
		// The existing text column can hold digest + UUID without a PG migration.
		const versionedHash = `${codeHash}:${crypto.randomUUID()}`;
		const { rows } = await this.sql`
			INSERT INTO login_otp (email, code_hash, expires_at, created_at)
			VALUES (${email}, ${versionedHash}, statement_timestamp() + ${OTP_TTL_MS} * interval '1 millisecond', statement_timestamp())
			ON CONFLICT (email) DO UPDATE SET code_hash = EXCLUDED.code_hash,
				created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at, attempts = 0
			WHERE login_otp.created_at <= EXCLUDED.created_at - ${OTP_RESEND_COOLDOWN_MS} * interval '1 millisecond'
			RETURNING ${this.sql.unsafe(postgresGeneration)} AS generation
		`;
		return rows[0]?.generation ?? null;
	}

	async readChallenge(email: string): Promise<OtpChallenge | null> {
		const { rows } = await this.sql`
			SELECT code_hash, expires_at, attempts, created_at, ${this.sql.unsafe(postgresGeneration)} AS generation
			FROM login_otp WHERE email = ${email}
		`;
		const row = rows[0];
		return row ? {
			generation: row.generation,
			codeHash: (row.code_hash as string).split(":", 1)[0],
			expiresAt: new Date(row.expires_at),
			attempts: Number(row.attempts),
			createdAt: new Date(row.created_at),
		} : null;
	}

	async recordChallengeFailure(email: string, generation: string): Promise<number | null> {
		const { rows } = await this.sql`
			UPDATE login_otp SET attempts = attempts + 1
			WHERE email = ${email} AND (${this.sql.unsafe(postgresGeneration)}) = ${generation}
				AND attempts < ${OTP_MAX_ATTEMPTS} AND expires_at > clock_timestamp()
			RETURNING attempts
		`;
		return rows[0] ? Number(rows[0].attempts) : null;
	}

	async consumeChallenge(email: string, generation: string): Promise<boolean> {
		const { rowCount } = await this.sql`
			DELETE FROM login_otp
			WHERE email = ${email} AND (${this.sql.unsafe(postgresGeneration)}) = ${generation}
				AND attempts < ${OTP_MAX_ATTEMPTS} AND expires_at > clock_timestamp()
		`;
		return rowCount === 1;
	}

	async clearChallenge(email: string, generation: string): Promise<void> {
		await this.sql`DELETE FROM login_otp WHERE email = ${email} AND (${this.sql.unsafe(postgresGeneration)}) = ${generation}`;
	}

	async incrementAttempts(email: string): Promise<number> {
		const { rows } = await this.sql`
			UPDATE login_otp
			SET attempts = attempts + 1
			WHERE email = ${email}
			RETURNING attempts
		`;
		const row = rows[0] as { attempts: number } | undefined;
		return row ? Number(row.attempts) : 0;
	}

	async deleteOtp(email: string): Promise<void> {
		await this.sql`DELETE FROM login_otp WHERE email = ${email}`;
	}
}

/** In-memory store for tests. */
export class MemoryOtpStore implements OtpStore, OtpChallengeStore {
	private map = new Map<string, OtpChallenge>();

	async saveOtp(email: string, codeHash: string, expiresAt: Date): Promise<void> {
		this.map.set(email, { generation: crypto.randomUUID(), codeHash, expiresAt, attempts: 0, createdAt: new Date() });
	}
	async getOtp(email: string): Promise<PendingOtp | null> {
		const challenge = await this.readChallenge(email);
		if (!challenge) return null;
		const { codeHash, expiresAt, attempts, createdAt } = challenge;
		return { codeHash, expiresAt, attempts, createdAt };
	}
	async readChallenge(email: string): Promise<OtpChallenge | null> {
		const v = this.map.get(email);
		return v ? { ...v } : null;
	}
	async issueChallenge(email: string, codeHash: string): Promise<string | null> {
		const now = Date.now();
		const existing = this.map.get(email);
		if (existing && now - existing.createdAt.getTime() < OTP_RESEND_COOLDOWN_MS) return null;
		const generation = crypto.randomUUID();
		this.map.set(email, { generation, codeHash, attempts: 0, createdAt: new Date(now), expiresAt: new Date(now + OTP_TTL_MS) });
		return generation;
	}
	private activeChallenge(email: string, generation: string): OtpChallenge | null {
		const pending = this.map.get(email);
		return pending?.generation === generation && pending.attempts < OTP_MAX_ATTEMPTS && pending.expiresAt.getTime() > Date.now()
			? pending : null;
	}
	async recordChallengeFailure(email: string, generation: string): Promise<number | null> {
		const pending = this.activeChallenge(email, generation);
		return pending ? ++pending.attempts : null;
	}
	async consumeChallenge(email: string, generation: string): Promise<boolean> {
		if (!this.activeChallenge(email, generation)) return false;
		return this.map.delete(email);
	}
	async clearChallenge(email: string, generation: string): Promise<void> {
		if (this.map.get(email)?.generation === generation) this.map.delete(email);
	}
	async incrementAttempts(email: string): Promise<number> {
		const v = this.map.get(email);
		if (!v) return 0;
		v.attempts += 1;
		return v.attempts;
	}
	async deleteOtp(email: string): Promise<void> {
		this.map.delete(email);
	}
}