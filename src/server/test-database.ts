import { readdirSync, readFileSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import type { AuthUser } from "./auth";
import { handleRpc, type Mutations, type Queries, type RpcOutcome } from "./rpc";

type ArgsOf<O> = O extends { run: (db: never, args: infer A) => unknown } ? A : never;
type ResultOf<O> = O extends { run: (...args: never[]) => Promise<infer R> } ? R : never;

function unwrap(outcome: RpcOutcome): unknown {
	if ("error" in outcome) throw new Error(outcome.error.message);
	return outcome.value;
}

export const statementsOf = (sql: string) =>
	sql.replace(/^\s*--.*$/gm, "").split(";").map((statement) => statement.trim()).filter(Boolean);

/** The real schema on an in-memory D1, and the operations as each user would call them. */
export async function testDatabase() {
	const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: "wrangler.jsonc", persist: false, remoteBindings: false });
	const db = proxy.env.DB;
	for (const file of readdirSync("migrations").sort()) {
		await db.batch(statementsOf(readFileSync(`migrations/${file}`, "utf8")).map((statement) => db.prepare(statement)));
	}

	return {
		db,
		dispose: () => proxy.dispose(),
		reset: () => db.batch([db.prepare('DELETE FROM "user"'), db.prepare("DELETE FROM coin_ledger")]),
		async signUp(name: string): Promise<AuthUser> {
			const user = { id: `id-${name}`, name, email: `${name}@example.test` };
			await db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, '2026-01-01', '2026-01-01')`)
				.bind(user.id, user.name, user.email).run();
			return user;
		},
		as: (user: AuthUser | null) => ({
			async query<N extends keyof Queries>(name: N, args: ArgsOf<Queries[N]>) {
				return unwrap((await handleRpc(db, user, { queries: [{ name, args }] })).queries[0]!) as ResultOf<Queries[N]>;
			},
			async mutate<N extends keyof Mutations>(name: N, args: ArgsOf<Mutations[N]>) {
				return unwrap((await handleRpc(db, user, { mutation: { name, args }, queries: [] })).mutation!) as ResultOf<Mutations[N]>;
			},
		}),
	};
}
