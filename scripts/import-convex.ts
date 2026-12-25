/**
 * One-off: turns a Convex export into SQL for D1, keeping every id, so
 * accounts, history and signed-in sessions carry over.
 *
 *   npx convex export --prod --path export.zip && unzip export.zip -d export
 *   node scripts/import-convex.ts export > import.sql
 *   wrangler d1 execute akin --remote --file import.sql
 *
 * Running it again refreshes what it wrote before. Undo records are left out:
 * they last seconds.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

type Doc = Record<string, unknown> & { _id: string; _creationTime: number };
type Value = string | number | null;

/** Tables whose rows hang from others come after them. */
const AUTH = "_components/betterAuth";

function read(root: string, table: string): Doc[] {
	const file = join(root, table, "documents.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Doc);
}

function literal(value: Value): string {
	if (value === null) return "NULL";
	if (typeof value === "number") return String(value);
	return `'${value.replaceAll("'", "''")}'`;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const whole = (value: unknown, fallback = 0): number => (typeof value === "number" ? Math.round(value) : fallback);
const wholeOrNull = (value: unknown): number | null => (typeof value === "number" ? Math.round(value) : null);
const json = (value: unknown): string | null => (Array.isArray(value) ? JSON.stringify(value) : null);
/** Better Auth keeps dates as ISO text in SQLite, and as milliseconds in Convex. */
const date = (value: unknown): string | null => (typeof value === "number" ? new Date(value).toISOString() : null);

export function convertExport(root: string): { sql: string; counts: Record<string, number>; skipped: string[] } {
	const lines: string[] = [];
	const counts: Record<string, number> = {};
	const skipped: string[] = [];

	function insert(table: string, key: string, rows: Record<string, Value>[]) {
		counts[table] = rows.length;
		for (const row of rows) {
			const columns = Object.keys(row);
			const updates = columns.filter((column) => column !== key).map((column) => `"${column}" = excluded."${column}"`);
			lines.push(
				`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")}) ON CONFLICT ("${key}") DO UPDATE SET ${updates.join(", ")};`,
			);
		}
	}

	/** Leaves out rows whose owner is gone, or that repeat one already kept. */
	function keep(table: string, docs: Doc[], reason: (doc: Doc) => string | null): Doc[] {
		return docs.filter((doc) => {
			const why = reason(doc);
			if (why) skipped.push(`${table} ${doc._id}: ${why}`);
			return !why;
		});
	}
	function unrepeated(key: (doc: Doc) => string) {
		const seen = new Set<string>();
		return (doc: Doc) => {
			if (seen.has(key(doc))) return "repeated";
			seen.add(key(doc));
			return null;
		};
	}

	const users = read(root, `${AUTH}/user`);
	const userIds = new Set(users.map((user) => user._id));
	const orphan = (field: string) => (doc: Doc) => (userIds.has(String(doc[field])) ? null : "no such user");

	insert("user", "id", users.map((doc) => ({
		id: doc._id, name: text(doc.name) ?? "", email: text(doc.email) ?? "", emailVerified: doc.emailVerified === true ? 1 : 0,
		image: text(doc.image), createdAt: date(doc.createdAt ?? doc._creationTime), updatedAt: date(doc.updatedAt ?? doc._creationTime),
	})));
	insert("account", "id", keep("account", read(root, `${AUTH}/account`), orphan("userId")).map((doc) => ({
		id: doc._id, accountId: text(doc.accountId), providerId: text(doc.providerId), userId: text(doc.userId),
		accessToken: text(doc.accessToken), refreshToken: text(doc.refreshToken), idToken: text(doc.idToken),
		accessTokenExpiresAt: date(doc.accessTokenExpiresAt), refreshTokenExpiresAt: date(doc.refreshTokenExpiresAt),
		scope: text(doc.scope), password: text(doc.password), createdAt: date(doc.createdAt), updatedAt: date(doc.updatedAt),
	})));
	insert("session", "id", keep("session", read(root, `${AUTH}/session`), orphan("userId")).map((doc) => ({
		id: doc._id, expiresAt: date(doc.expiresAt), token: text(doc.token), createdAt: date(doc.createdAt), updatedAt: date(doc.updatedAt),
		ipAddress: text(doc.ipAddress), userAgent: text(doc.userAgent), userId: text(doc.userId),
	})));

	insert("profiles", "id", keep("profiles", read(root, "profiles"), orphan("userId")).map((doc) => ({
		id: doc._id, user_id: text(doc.userId), display_name: text(doc.displayName) ?? "", username: text(doc.username), email: text(doc.email) ?? "",
		pet_skin: text(doc.petSkin), pet_hair: text(doc.petHair), owned_pet_skins: json(doc.ownedPetSkins), time_zone: text(doc.timeZone),
		last_reviewed_on: text(doc.lastReviewedOn), recent_icons: json(doc.recentIcons) ?? "[]", imported_local_data_at: wholeOrNull(doc.importedLocalDataAt),
		created_at: whole(doc.createdAt), updated_at: whole(doc.updatedAt),
	})));
	insert("wallets", "user_id", keep("wallets", read(root, "wallets"), orphan("userId")).map((doc) => ({
		user_id: text(doc.userId), balance: whole(doc.balance), lifetime_earned: whole(doc.lifetimeEarned), xp: whole(doc.xp), updated_at: whole(doc.updatedAt),
	})));

	const streaks = keep("streaks", read(root, "streaks"), orphan("userId"));
	const streakIds = new Set(streaks.map((streak) => streak._id));
	insert("streaks", "id", streaks.map((doc) => ({
		id: doc._id, user_id: text(doc.userId), client_id: text(doc.clientId), name: text(doc.name), icon: text(doc.icon), days: whole(doc.days),
		created_on: text(doc.createdOn), reward_eligible: (doc.rewardEligible ?? doc.coinEligible) === true ? 1 : 0, sort_order: whole(doc.sortOrder),
		deleted_at: wholeOrNull(doc.deletedAt), created_at: whole(doc.createdAt), updated_at: whole(doc.updatedAt),
	})));
	const repeatedDay = unrepeated((doc) => `${doc.streakId} ${doc.localDate}`);
	insert("check_ins", "id", keep("checkIns", read(root, "checkIns"), (doc) =>
		orphan("userId")(doc) ?? (streakIds.has(String(doc.streakId)) ? null : "no such streak") ?? repeatedDay(doc)).map((doc) => ({
		id: doc._id, user_id: text(doc.userId), streak_id: text(doc.streakId), local_date: text(doc.localDate), completed_at: whole(doc.completedAt), source: text(doc.source),
	})));
	insert("coin_ledger", "id", keep("coinLedger", read(root, "coinLedger"), (doc) => orphan("userId")(doc)).map((doc) => ({
		id: doc._id, user_id: text(doc.userId), check_in_id: text(doc.checkInId), streak_id: text(doc.streakId), local_date: text(doc.localDate),
		amount: whole(doc.amount), created_at: whole(doc.createdAt),
	})));
	insert("friendships", "id", keep("friendships", read(root, "friendships"), (doc) => orphan("requesterId")(doc) ?? orphan("recipientId")(doc)).map((doc) => ({
		id: doc._id, pair_key: [String(doc.requesterId), String(doc.recipientId)].sort().join(":"), requester_id: text(doc.requesterId),
		recipient_id: text(doc.recipientId), status: text(doc.status), created_at: whole(doc.createdAt), updated_at: whole(doc.updatedAt),
	})));
	return { sql: `${lines.join("\n")}\n`, counts, skipped };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const root = process.argv[2];
	if (!root || !existsSync(join(root, AUTH, "user"))) throw new Error(`Usage: node scripts/import-convex.ts <unzipped export>; ${AUTH}/user must be in it`);
	const { sql, counts, skipped } = convertExport(root);
	process.stdout.write(sql);
	console.error(counts, skipped.length ? { skipped } : "");
}
