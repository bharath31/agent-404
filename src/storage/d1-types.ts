/** Structural subset of the native D1 binding used by the D1 adapters. */

export interface D1Meta {
	changed_db?: boolean;
	changes?: number;
	duration?: number;
	last_row_id?: number;
	rows_read?: number;
	rows_written?: number;
	size_after?: number;
}

export interface D1Result<T = unknown> {
	results?: T[];
	success: boolean;
	meta?: D1Meta;
	error?: string;
}

export interface D1Statement {
	bind(...values: unknown[]): D1Statement;
	first<T = unknown>(): Promise<T | null>;
	all<T = unknown>(): Promise<D1Result<T>>;
	run(): Promise<D1Result>;
}

export interface D1Database {
	prepare(sql: string): D1Statement;
	batch<T = unknown>(statements: D1Statement[]): Promise<D1Result<T>[]>;
}
