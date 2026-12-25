/** @vitest-environment node */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { testDatabase } from "../src/server/test-database";
import { convertExport } from "./import-convex";

let app: Awaited<ReturnType<typeof testDatabase>>;
beforeAll(async () => {
	app = await testDatabase();
}, 60_000);
afterAll(() => app.dispose());

it("carries an account over with its ids, twice without harm", async () => {
	const root = mkdtempSync(join(tmpdir(), "convex-export-"));
	const table = (name: string, ...docs: object[]) => {
		mkdirSync(join(root, name), { recursive: true });
		writeFileSync(join(root, name, "documents.jsonl"), docs.map((doc) => `${JSON.stringify({ _creationTime: 1.5, ...doc })}\n`).join(""));
	};
	const at = { createdAt: 1_760_000_000_000, updatedAt: 1_760_000_000_000 };
	table("_components/betterAuth/user", { _id: "u1", name: "O'Nova; x", email: "nova@example.test", emailVerified: true, ...at });
	table("_components/betterAuth/session", { _id: "se1", userId: "u1", token: "t", expiresAt: 1_790_000_000_000, ...at }, { _id: "se2", userId: "gone", token: "t2", ...at });
	table("_components/betterAuth/account", { _id: "a1", userId: "u1", accountId: "42", providerId: "github", ...at });
	table("profiles", { _id: "p1", userId: "u1", displayName: "Nova", username: "nova", email: "nova@example.test", lastReviewedOn: "2026-07-20", recentIcons: ["📚"], importedLocalDataAt: 5, ...at });
	table("wallets", { _id: "w1", userId: "u1", balance: 30, lifetimeEarned: 40, updatedAt: 1 });
	table("streaks", { _id: "s1", userId: "u1", clientId: "c1", name: "Read", icon: "📚", days: 4, createdOn: "2026-07-01", coinEligible: true, sortOrder: 0, ...at });
	const checkIn = { userId: "u1", streakId: "s1", localDate: "2026-07-20", completedAt: 9.4, source: "today" };
	table("checkIns", { _id: "c1", ...checkIn }, { _id: "c2", ...checkIn });
	table("coinLedger", { _id: "l1", userId: "u1", checkInId: "c1", streakId: "s1", localDate: "2026-07-20", amount: 1, reason: "streak_completion", createdAt: 1 });

	const { sql, counts, skipped } = convertExport(root);
	const statements = sql.trim().split("\n");
	for (let round = 0; round < 2; round += 1) await app.db.batch(statements.map((statement) => app.db.prepare(statement)));

	expect(counts).toMatchObject({ user: 1, session: 1, account: 1, profiles: 1, streaks: 1, check_ins: 1, coin_ledger: 1, friendships: 0 });
	expect(skipped).toEqual(["session se2: no such user", "checkIns c2: repeated"]);
	const me = app.as({ id: "u1", name: "Nova", email: "nova@example.test" });
	expect(await me.query("dashboard.get", {})).toMatchObject({
		user: { username: "nova" }, streaks: [{ id: "c1", days: 4, rewardEligible: true }],
		checkIns: [{ streakId: "c1", completedOn: "2026-07-20", completedAt: 9 }], wallet: { balance: 30, lifetimeEarned: 40, xp: 0 },
	});
	// Accounts from before skins were sold one by one own them all.
	expect((await me.query("pet.get", {})).ownedSkinIds).toHaveLength(6);
	expect(await app.db.prepare('SELECT name, createdAt FROM "user"').first()).toEqual({ name: "O'Nova; x", createdAt: "2025-10-09T08:53:20.000Z" });
});
