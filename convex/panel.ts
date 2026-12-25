import { v } from "convex/values";
import { internal } from "./_generated/api";
import { httpAction, internalQuery } from "./_generated/server";
import { listActiveStreaks } from "./lib/streaks";
import { getWallet } from "./lib/users";

/** The newest accounts one answer lists; `truncated` says when there are more. */
export const PANEL_ACCOUNT_LIMIT = 200;
/** Check-ins read per account, newest first: enough for the days the panel draws. */
const CHECK_INS_PER_ACCOUNT = 100;

/**
 * Accounts for the author's private dashboard: who joined, how much they keep
 * going, never what their goals are called.
 */
export const accounts = internalQuery({
	args: { limit: v.number() },
	handler: async (ctx, { limit }) => {
		const profiles = await ctx.db.query("profiles").order("desc").take(limit + 1);
		const rows = await Promise.all(
			profiles.slice(0, limit).map(async (profile) => {
				const [streaks, checkIns, wallet] = await Promise.all([
					listActiveStreaks(ctx, profile.userId),
					ctx.db
						.query("checkIns")
						.withIndex("by_user", (query) => query.eq("userId", profile.userId))
						.order("desc")
						.take(CHECK_INS_PER_ACCOUNT),
					getWallet(ctx, profile.userId),
				]);
				return {
					id: profile.userId,
					name: profile.displayName,
					username: profile.username ?? null,
					email: profile.email,
					createdAt: profile.createdAt,
					streaks: streaks.length,
					bestStreak: Math.max(0, ...streaks.map((streak) => streak.days)),
					xp: wallet?.xp ?? 0,
					// Imported history was not done here, so it is not activity.
					checkIns: checkIns
						.filter((checkIn) => checkIn.source !== "import")
						.map((checkIn) => checkIn.completedAt),
				};
			}),
		);
		return { accounts: rows, truncated: profiles.length > limit };
	},
});

/**
 * `GET /panel/accounts`, for the dashboard's Worker only: it sends the
 * `PANEL_TOKEN` both sides keep as a secret. Without one set, it does not exist.
 */
export const accountsEndpoint = httpAction(async (ctx, request) => {
	const token = process.env.PANEL_TOKEN;
	if (!token) return new Response("Not found", { status: 404 });
	if (!(await sameSecret(request.headers.get("Authorization") ?? "", `Bearer ${token}`))) {
		return new Response("Unauthorized", { status: 401 });
	}
	const answer = await ctx.runQuery(internal.panel.accounts, { limit: PANEL_ACCOUNT_LIMIT });
	return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
});

/** Compares digests, so the time it takes says nothing about the secret. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
	const digest = async (value: string) =>
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
	const [left, right] = await Promise.all([digest(given), digest(expected)]);
	return left.reduce((difference, byte, index) => difference | (byte ^ right[index]!), 0) === 0;
}
