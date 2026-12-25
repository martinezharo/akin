/** @vitest-environment node */

import { getMigrations } from "better-auth/db/migration";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { authOptions, handleAuth, sessionUser } from "./auth";
import { addLocalDays } from "./dates";
import { testDatabase } from "./test-database";
import { UNDO_WINDOW_MS } from "./undo";

// Each call is several round trips to a real D1, which a busy machine makes slow.
vi.setConfig({ testTimeout: 30_000 });

const TODAY = "2026-07-23";
const CLOCK = { today: TODAY, timeZone: "Europe/Madrid" };

let app: Awaited<ReturnType<typeof testDatabase>>;

beforeAll(async () => {
	app = await testDatabase();
}, 60_000);
afterAll(() => app.dispose());
beforeEach(() => vi.useFakeTimers({ now: new Date("2026-07-23T12:00:00Z"), toFake: ["Date"] }));
afterEach(async () => {
	vi.useRealTimers();
	await app.reset();
});

const rows = async <T = Record<string, unknown>>(sql: string) => (await app.db.prepare(sql).all<T>()).results;
const run = (sql: string, ...values: unknown[]) => app.db.prepare(sql).bind(...values).run();

/** Someone past their first visit, with their streaks reviewed up to a day. */
async function account(name: string, lastReviewedOn = TODAY) {
	const user = await app.signUp(name);
	const me = app.as(user);
	await me.mutate("users.ensure", CLOCK);
	await me.mutate("users.finishLocalImport", { ...CLOCK, lastReviewedOn: TODAY, recentIcons: [] });
	await run("UPDATE profiles SET last_reviewed_on = ? WHERE user_id = ?", lastReviewedOn, user.id);
	return { user, me };
}

const addStreak = (userId: string, clientId: string, createdOn: string) =>
	run(
		"INSERT INTO streaks (id, user_id, client_id, name, icon, days, created_on, reward_eligible, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?3, '✨', 0, ?4, 1, 0, 0, 0)",
		`${userId}-${clientId}`, userId, clientId, createdOn,
	);

describe("schema", () => {
	it("has everything Better Auth asks for", async () => {
		const { toBeCreated, toBeAdded } = await getMigrations(authOptions({
			DB: app.db, SITE_URL: "https://akin.test", BETTER_AUTH_SECRET: "x".repeat(32), GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret",
		}));
		expect({ toBeCreated, toBeAdded }).toEqual({ toBeCreated: [], toBeAdded: [] });
	});
});

describe("access", () => {
	it("only has guests where no secret is set", async () => {
		const env = { DB: app.db, SITE_URL: "https://akin.test" };
		const ask = (path: string) => handleAuth(env, new Request(`https://akin.test/api/auth/${path}`));
		expect(await (await ask("get-session")).json()).toBeNull();
		expect((await ask("sign-in/social")).status).toBe(503);
		expect(await sessionUser(env, new Headers())).toBeNull();
	});

	it("refuses anyone signed out, unknown operations and malformed arguments", async () => {
		const { me } = await account("nova");
		await expect(app.as(null).query("dashboard.get", {})).rejects.toThrow("Sign in");
		await expect(app.as(null).mutate("pet.setHair", { hairId: "mint" })).rejects.toThrow("Sign in");
		await expect(me.mutate("toString" as never, {} as never)).rejects.toThrow("Unknown operation");
		await expect(me.mutate("streaks.adjustDays", { streakId: "s", days: "9" as never })).rejects.toThrow("Invalid arguments");
	});

	it("never touches another account's streaks", async () => {
		const { user } = await account("nova");
		const { me: milo } = await account("milo");
		await addStreak(user.id, "mine", TODAY);
		await expect(milo.mutate("streaks.rename", { streakId: "mine", name: "Stolen" })).rejects.toThrow("Streak not found");
	});
});

describe("completing a day", () => {
	it("pays once for the same tap made twice at the same time", async () => {
		const { user, me } = await account("nova");
		await addStreak(user.id, "read", addLocalDays(TODAY, -2));
		const taps = await Promise.all(Array.from({ length: 4 }, () => me.mutate("progress.completeToday", { streakId: "read", today: TODAY })));
		expect(taps.filter((tap) => tap.completed)).toHaveLength(1);
		const dashboard = await me.query("dashboard.get", {});
		expect(dashboard?.streaks[0]?.days).toBe(1);
		expect(dashboard?.wallet).toEqual({ balance: 21, lifetimeEarned: 21, xp: 1 });
		expect(dashboard?.checkIns).toHaveLength(1);
	});

	it("keeps every one of several changes made at once", async () => {
		const { user, me } = await account("nova");
		const ids = ["a", "b", "c", "d"];
		for (const id of ids) await addStreak(user.id, id, addLocalDays(TODAY, -2));
		await Promise.all(ids.map((streakId) => me.mutate("progress.completeToday", { streakId, today: TODAY })));
		expect((await me.query("dashboard.get", {}))?.wallet.balance).toBe(24);
	});

	it("undoes only its own reward and preserves later edits", async () => {
		const { user, me } = await account("nova");
		await addStreak(user.id, "read", addLocalDays(TODAY, -2));
		const { undoId } = await me.mutate("progress.completeToday", { streakId: "read", today: TODAY });
		await me.mutate("streaks.adjustDays", { streakId: "read", days: 9 });
		await run("UPDATE wallets SET balance = 16");
		await me.mutate("progress.undo", { undoId: undoId! });

		const dashboard = await me.query("dashboard.get", {});
		expect(dashboard?.streaks[0]?.days).toBe(9);
		expect(dashboard?.wallet).toEqual({ balance: 15, lifetimeEarned: 20, xp: 0 });
		expect(dashboard?.checkIns).toEqual([]);
		expect(await rows("SELECT * FROM coin_ledger")).toEqual([]);
		await expect(me.mutate("progress.undo", { undoId: undoId! })).rejects.toThrow("no longer available");
	});

	it("restores the count when nothing else changed, only inside the window and only for its owner", async () => {
		const { user, me } = await account("nova");
		const { me: milo } = await account("milo");
		await addStreak(user.id, "read", addLocalDays(TODAY, -2));
		const first = await me.mutate("progress.completeToday", { streakId: "read", today: TODAY });
		await expect(milo.mutate("progress.undo", { undoId: first.undoId! })).rejects.toThrow("no longer available");
		await me.mutate("progress.undo", { undoId: first.undoId! });
		expect((await me.query("dashboard.get", {}))?.streaks[0]?.days).toBe(0);

		const second = await me.mutate("progress.completeToday", { streakId: "read", today: TODAY });
		vi.setSystemTime(Date.now() + UNDO_WINDOW_MS + 1);
		await expect(me.mutate("progress.undo", { undoId: second.undoId! })).rejects.toThrow("no longer available");
	});

	it("refuses a date that is not today where the user is", async () => {
		const { user, me } = await account("nova");
		await addStreak(user.id, "read", addLocalDays(TODAY, -2));
		await expect(me.mutate("progress.completeToday", { streakId: "read", today: addLocalDays(TODAY, 1) })).rejects.toThrow("out of sync");
	});

	it("sweeps undo records nobody can use", async () => {
		const { user, me } = await account("nova");
		for (const id of ["a", "b"]) await addStreak(user.id, id, addLocalDays(TODAY, -2));
		await me.mutate("progress.completeToday", { streakId: "a", today: TODAY });
		vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
		await me.mutate("progress.completeToday", { streakId: "b", today: TODAY });
		expect(await rows("SELECT id FROM undo_records")).toHaveLength(1);
	});
});

describe("reviewing missed days", () => {
	it("resolves more than a year in batches with one reward cap", async () => {
		const firstDay = addLocalDays(TODAY, -401);
		const { user, me } = await account("nova", addLocalDays(firstDay, -1));
		await addStreak(user.id, "gap", firstDay);
		const days = Array.from({ length: 401 }, (_, index) => addLocalDays(firstDay, index));
		const rewards: number[] = [];
		for (let index = 0; index < days.length; index += 30) {
			const result = await me.mutate("progress.resolveGap", {
				days: days.slice(index, index + 30), today: TODAY, answers: [{ streakId: "gap", completed: true }], reviewSessionId: "long",
			});
			rewards.push(result.coinsAwarded);
		}
		expect(rewards).toEqual([3, ...Array(13).fill(0)]);
		expect(await rows("SELECT last_reviewed_on FROM profiles")).toEqual([{ last_reviewed_on: addLocalDays(TODAY, -1) }]);
		expect(await rows("SELECT days, (SELECT COUNT(*) FROM check_ins) AS checkIns FROM streaks")).toEqual([{ days: 401, checkIns: 401 }]);
	});

	it("undoes a whole review at once", async () => {
		const { user, me } = await account("nova", addLocalDays(TODAY, -3));
		for (const id of ["kept", "missed"]) await addStreak(user.id, id, addLocalDays(TODAY, -10));
		await run("UPDATE streaks SET days = 5");
		const answers = [{ streakId: "kept", completed: true }, { streakId: "missed", completed: false }];
		let undoId = "";
		for (const back of [-2, -1]) {
			({ undoId } = await me.mutate("progress.resolveDay", { day: addLocalDays(TODAY, back), today: TODAY, answers, reviewSessionId: "review" }));
		}
		expect((await me.query("dashboard.get", {}))?.streaks.map((s) => [s.id, s.days]).sort()).toEqual([["kept", 7], ["missed", 0]]);
		await me.mutate("progress.undo", { undoId });
		const dashboard = await me.query("dashboard.get", {});
		expect(dashboard?.streaks.map((s) => s.days)).toEqual([5, 5]);
		expect(dashboard?.lastReviewedOn).toBe(addLocalDays(TODAY, -3));
		expect(dashboard?.wallet.balance).toBe(20);
	});

	it("never pays for the day a streak was created", async () => {
		const createdOn = addLocalDays(TODAY, -2);
		const { user, me } = await account("nova", addLocalDays(createdOn, -1));
		await addStreak(user.id, "new", createdOn);
		const resolve = (day: string) =>
			me.mutate("progress.resolveDay", { day, today: TODAY, answers: [{ streakId: "new", completed: true }], reviewSessionId: "s" });
		expect((await resolve(createdOn)).coinsAwarded).toBe(0);
		expect((await resolve(addLocalDays(createdOn, 1))).coinsAwarded).toBe(1);
		await expect(resolve(addLocalDays(createdOn, 1))).rejects.toThrow("out of sequence");
	});
});

describe("the dashboard", () => {
	it("carries only check-ins since the last reviewed day, of streaks still there", async () => {
		const { user, me } = await account("nova", addLocalDays(TODAY, -2));
		for (const id of ["read", "gone"]) await addStreak(user.id, id, addLocalDays(TODAY, -100));
		for (const [id, back] of [["read", -90], ["read", -1], ["read", 0], ["gone", 0]] as const) {
			await run("INSERT INTO check_ins VALUES (?, ?, ?, ?, 0, 'import')", `${id}${back}`, user.id, `${user.id}-${id}`, addLocalDays(TODAY, back));
		}
		await me.mutate("streaks.remove", { streakId: "gone" });
		expect((await me.query("dashboard.get", {}))?.checkIns.map((c) => c.completedOn)).toEqual([addLocalDays(TODAY, -1), TODAY]);
	});

	it("moves the review marker over days that need no question", async () => {
		const { user, me } = await account("nova", addLocalDays(TODAY, -4));
		await addStreak(user.id, "read", addLocalDays(TODAY, -10));
		await run("INSERT INTO check_ins VALUES ('c', ?, ?, ?, 0, 'today')", user.id, `${user.id}-read`, addLocalDays(TODAY, -3));
		await me.mutate("users.ensure", CLOCK);
		expect((await me.query("dashboard.get", {}))?.lastReviewedOn).toBe(addLocalDays(TODAY, -3));
	});
});

describe("streaks", () => {
	it("creates once, orders, deletes and brings back", async () => {
		const { me } = await account("nova");
		const make = (clientId: string) => me.mutate("streaks.create", { clientId, name: `  ${clientId}   goal `, icon: "📚", createdOn: TODAY });
		await make("a");
		await make("a");
		await make("b");
		expect((await me.query("dashboard.get", {}))?.streaks.map((s) => s.name)).toEqual(["a goal", "b goal"]);
		const { undoId, name } = await me.mutate("streaks.remove", { streakId: "a" });
		expect(name).toBe("a goal");
		expect((await me.query("dashboard.get", {}))?.streaks).toHaveLength(1);
		await me.mutate("progress.undo", { undoId });
		expect((await me.query("dashboard.get", {}))?.streaks).toHaveLength(2);
	});

	it("rewards ten at most", async () => {
		const { me } = await account("nova");
		const results = [];
		for (let index = 0; index < 11; index += 1) {
			results.push(await me.mutate("streaks.create", { clientId: `s${index}`, name: "Goal", icon: "✨", createdOn: TODAY }));
		}
		expect(results.map((result) => result.rewardEligible)).toEqual([...Array(10).fill(true), false]);
		await expect(me.mutate("streaks.setRewardEligible", { streakId: "s10", rewardEligible: true })).rejects.toThrow("Only 10");
		await me.mutate("streaks.setRewardEligible", { streakId: "s0", rewardEligible: false });
		await me.mutate("streaks.setRewardEligible", { streakId: "s10", rewardEligible: true });
	});
});

describe("bringing over a guest's data", () => {
	it("repeats safely, drops what it cannot use and finishes last", async () => {
		const me = app.as(await app.signUp("guest"));
		const createdOn = addLocalDays(TODAY, -4);
		const streaks = [
			{ clientId: "nameless", name: "   ", icon: "📚", days: 3, createdOn },
			{ clientId: "undated", name: "Undated", icon: "📚", days: 3, createdOn: "not-a-date" },
			{ clientId: "kept", name: "  Too   much   space  ", icon: "  ", days: 4, createdOn },
		];
		const checkIns = [
			{ streakId: "kept", completedOn: "13-13-13" },
			{ streakId: "kept", completedOn: addLocalDays(TODAY, -9) },
			{ streakId: "kept", completedOn: addLocalDays(TODAY, -1) },
			{ streakId: "nobody", completedOn: addLocalDays(TODAY, -1) },
		];
		for (let round = 0; round < 2; round += 1) {
			expect(await me.mutate("users.prepareLocalImport", { ...CLOCK, streaks })).toEqual({ ready: true });
			await me.mutate("users.importLocalCheckIns", { ...CLOCK, checkIns });
		}
		expect((await me.query("users.current", {})).needsLocalImport).toBe(true);
		expect(await me.mutate("users.finishLocalImport", { ...CLOCK, lastReviewedOn: "not-a-date", recentIcons: ["📚", "  "] })).toEqual({ imported: true });
		expect(await me.mutate("users.prepareLocalImport", { ...CLOCK, streaks })).toEqual({ ready: false });

		const dashboard = await me.query("dashboard.get", {});
		expect(dashboard).toMatchObject({ lastReviewedOn: TODAY, recentIcons: ["📚"], streaks: [{ id: "kept", name: "Too much space", icon: "✨", days: 4 }] });
		expect(await rows("SELECT local_date, source FROM check_ins")).toEqual([{ local_date: addLocalDays(TODAY, -1), source: "import" }]);
	});
});

describe("the pet", () => {
	it("charges for a skin once, and never more than there is", async () => {
		const { me } = await account("nova");
		await run("UPDATE wallets SET balance = 100");
		await Promise.all([me.mutate("pet.purchaseSkin", { skinId: "berry" }), me.mutate("pet.purchaseSkin", { skinId: "berry" })]);
		expect(await me.query("pet.get", {})).toMatchObject({ skinId: "berry", ownedSkinIds: ["ember", "berry"], balance: 25 });
		await me.mutate("pet.purchaseSkin", { skinId: "ember" });
		await me.mutate("pet.purchaseSkin", { skinId: "berry" });
		expect((await me.query("pet.get", {})).balance).toBe(25);
		await expect(me.mutate("pet.purchaseSkin", { skinId: "sky" })).rejects.toThrow("Not enough coins");
	});
});

describe("friends", () => {
	async function named(name: string) {
		const { user, me } = await account(name);
		await me.mutate("users.setUsername", { username: name });
		return { user, me, find: async (username: string) => (await me.query("friendships.search", { username, today: TODAY }))[0]! };
	}

	it("gives a username to one person", async () => {
		await named("nova");
		const { me } = await account("milo");
		await expect(me.mutate("users.setUsername", { username: "NOVA" })).rejects.toThrow("USERNAME_TAKEN");
		await expect(me.mutate("users.setUsername", { username: "no" })).rejects.toThrow("USERNAME_INVALID");
	});

	it("tells the slower of two people asking for a username at once that it is taken", async () => {
		const people = await Promise.all(["nova", "milo", "ivy"].map((name) => account(name)));
		const asked = await Promise.allSettled(people.map(({ me }) => me.mutate("users.setUsername", { username: "akin" })));
		expect(asked.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		for (const result of asked) if (result.status === "rejected") expect(String(result.reason)).toContain("USERNAME_TAKEN");
	});

	it("moves a request from pending to friends, answered only by its recipient", async () => {
		const [nova, milo, ivy] = [await named("nova"), await named("milo"), await named("ivy")];
		await nova.me.mutate("friendships.send", { profileId: (await nova.find("mil")).id });
		// Asking back does not make a second request.
		await milo.me.mutate("friendships.send", { profileId: (await milo.find("nova")).id });
		expect((await nova.me.query("friendships.list", { today: TODAY })).outgoing.map((p) => p.username)).toEqual(["milo"]);
		const { incoming } = await milo.me.query("friendships.list", { today: TODAY });
		expect(incoming.map((p) => p.username)).toEqual(["nova"]);

		const requestId = incoming[0]!.requestId!;
		for (const other of [ivy, nova]) {
			await expect(other.me.mutate("friendships.respond", { requestId, accept: true })).rejects.toThrow("no longer available");
		}
		await milo.me.mutate("friendships.respond", { requestId, accept: true });
		expect((await nova.me.query("friendships.list", { today: TODAY })).friends[0]?.username).toBe("milo");
		expect((await milo.me.query("friendships.list", { today: TODAY })).friends[0]?.username).toBe("nova");
		expect((await nova.find("milo")).relationship).toBe("friends");
		expect((await ivy.find("milo")).relationship).toBe("none");
	});

	it("ranks by the rolling week, apart from lifetime XP", async () => {
		const [nova, milo] = [await named("nova"), await named("milo")];
		await run("UPDATE wallets SET xp = 42 WHERE user_id = ?", milo.user.id);
		// Today and the six days before it.
		for (const back of [0, -6, -7]) {
			await run("INSERT INTO coin_ledger VALUES (?1, ?2, ?1, 's', ?3, 1, 0)", `l${back}`, milo.user.id, addLocalDays(TODAY, back));
		}
		expect(await nova.find("milo")).toMatchObject({ weeklyXp: 2, xp: 42 });
	});
});
