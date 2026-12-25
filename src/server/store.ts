/**
 * Reads and writes one user's data in D1.
 *
 * D1 has no interactive transactions: a batch is atomic, but nothing ties it
 * to what was read before it. So a write collects its statements in a
 * `UserWrite`, and the batch that runs them starts by moving the user's
 * version on from the one it began with. If another write got there first, the
 * version cannot move, the whole batch rolls back, and the operation runs
 * again on what is there now.
 */
import type { AuthUser } from "./auth";

const MAX_ATTEMPTS = 5;

/** Fails on `version`'s NOT NULL when the stored version is not the expected one. */
const ADVANCE_VERSION = `INSERT INTO user_versions (user_id, version) VALUES (?1, 1)
	ON CONFLICT (user_id) DO UPDATE SET version = CASE WHEN version = ?2 THEN version + 1 END`;

type Value = string | number | null;

export class Reader {
	constructor(
		readonly db: D1Database,
		readonly user: AuthUser,
	) {}

	async first<T>(sql: string, ...values: Value[]): Promise<T | null> {
		return await this.db.prepare(sql).bind(...values).first<T>();
	}

	async all<T>(sql: string, ...values: Value[]): Promise<T[]> {
		return (await this.db.prepare(sql).bind(...values).all<T>()).results;
	}
}

/** Reads see the database as it was: a statement written here lands with the rest, at the end. */
export class UserWrite extends Reader {
	readonly statements: D1PreparedStatement[] = [];
	private readonly taken = new Map<string, Error>();

	write(sql: string, ...values: Value[]): void {
		this.statements.push(this.db.prepare(sql).bind(...values));
	}

	/** What to say when another user takes a unique value between the check and the write. */
	ifTaken(column: string, error: Error): void {
		this.taken.set(`UNIQUE constraint failed: ${column}`, error);
	}

	explain(error: unknown): unknown {
		const message = error instanceof Error ? error.message : "";
		return [...this.taken].find(([constraint]) => message.includes(constraint))?.[1] ?? error;
	}
}

const isVersionConflict = (error: unknown) =>
	error instanceof Error && error.message.includes("NOT NULL constraint failed: user_versions.version");

export async function writeAsUser<T>(
	db: D1Database,
	user: AuthUser,
	operation: (write: UserWrite) => Promise<T>,
): Promise<T> {
	for (let attempt = 1; ; attempt += 1) {
		const version = await db
			.prepare("SELECT version FROM user_versions WHERE user_id = ?")
			.bind(user.id)
			.first<number>("version");
		const write = new UserWrite(db, user);
		const result = await operation(write);
		if (write.statements.length === 0) return result;
		try {
			await db.batch([db.prepare(ADVANCE_VERSION).bind(user.id, version ?? 0), ...write.statements]);
			return result;
		} catch (error) {
			if (!isVersionConflict(error) || attempt === MAX_ATTEMPTS) throw write.explain(error);
		}
	}
}

export const newId = () => crypto.randomUUID();
