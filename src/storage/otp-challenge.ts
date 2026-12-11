import type { PendingOtp } from "./otp";

export const OTP_RESEND_COOLDOWN_MS = 30_000;

export interface OtpChallenge extends PendingOtp {
	/** Opaque, stable across attempt increments and distinct on each issue. */
	generation: string;
}

/** All inputs are the normalized mailbox address, not an Auth0 subject.
 * A null/false result cannot authorize delivery or sign-in. */
export interface OtpChallengeStore {
	issueChallenge(email: string, codeHash: string): Promise<string | null>;
	readChallenge(email: string): Promise<OtpChallenge | null>;
	recordChallengeFailure(email: string, generation: string): Promise<number | null>;
	consumeChallenge(email: string, generation: string): Promise<boolean>;
	clearChallenge(email: string, generation: string): Promise<void>;
}
