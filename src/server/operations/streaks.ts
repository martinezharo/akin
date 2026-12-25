import { MAX_REWARD_STREAKS } from "@/domain/rewards/reward-rules";
import { assertCurrentLocalDate } from "../dates";
import { AppError } from "../errors";
import { findStreak, listActiveStreaks, requireProfile, type StreakRow } from "../rows";
import { newId, type UserWrite } from "../store";
import { recordUndo } from "../undo";

const MAX_DAYS = 1_000_000;
export const MAX_RECENT_ICONS = 8;

export const clampDays = (days: number) =>
	Number.isFinite(days) ? Math.max(0, Math.min(MAX_DAYS, Math.floor(days))) : 0;

/** What a name or icon is once tidied up; null when nothing worth keeping is left. */
export const tidyName = (name: string) => name.trim().replace(/\s+/g, " ") || null;
export const tidyIcon = (icon: string) => icon.trim() || null;

function streakName(value: string): string {
	const name = tidyName(value);
	if (!name || name.length > 80) throw new AppError("INVALID_STREAK_NAME", "Invalid streak name");
	return name;
}

function streakIcon(value: string): string {
	const icon = tidyIcon(value);
	if (!icon || icon.length > 32) throw new AppError("INVALID_ICON", "Invalid streak icon");
	return icon;
}

const rewardedCount = (streaks: StreakRow[]) => streaks.filter((streak) => streak.reward_eligible === 1).length;

export async function create(
	db: UserWrite,
	{ clientId, name, icon, createdOn }: { clientId: string; name: string; icon: string; createdOn: string },
) {
	const profile = await requireProfile(db);
	assertCurrentLocalDate(createdOn, profile.time_zone ?? "UTC");
	// A deleted streak keeps its row, and so its id: a repeated request must not bring it back.
	const existing = await db.first<StreakRow>("SELECT * FROM streaks WHERE user_id = ? AND client_id = ?", db.user.id, clientId);
	if (existing) return { rewardEligible: existing.reward_eligible === 1 };

	const streaks = await listActiveStreaks(db);
	const rewardEligible = rewardedCount(streaks) < MAX_REWARD_STREAKS;
	const now = Date.now();
	db.write(
		`INSERT INTO streaks (id, user_id, client_id, name, icon, days, created_on, reward_eligible, sort_order, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
		newId(), db.user.id, clientId, streakName(name), streakIcon(icon), createdOn, rewardEligible ? 1 : 0, streaks.length, now, now,
	);
	return { rewardEligible };
}

async function update(db: UserWrite, clientId: string, column: "name" | "icon" | "days" | "reward_eligible", value: string | number) {
	const streak = await findStreak(db, clientId);
	db.write(`UPDATE streaks SET ${column} = ?, updated_at = ? WHERE id = ?`, value, Date.now(), streak.id);
}

export const rename = (db: UserWrite, { streakId, name }: { streakId: string; name: string }) =>
	update(db, streakId, "name", streakName(name));

export const updateIcon = (db: UserWrite, { streakId, icon }: { streakId: string; icon: string }) =>
	update(db, streakId, "icon", streakIcon(icon));

export const adjustDays = (db: UserWrite, { streakId, days }: { streakId: string; days: number }) =>
	update(db, streakId, "days", clampDays(days));

export async function rememberIcon(db: UserWrite, { icon: value }: { icon: string }) {
	const profile = await requireProfile(db);
	const icon = streakIcon(value);
	const recent = (JSON.parse(profile.recent_icons) as string[]).filter((candidate) => candidate !== icon);
	db.write(
		"UPDATE profiles SET recent_icons = ?, updated_at = ? WHERE user_id = ?",
		JSON.stringify([icon, ...recent].slice(0, MAX_RECENT_ICONS)), Date.now(), db.user.id,
	);
}

export async function remove(db: UserWrite, { streakId }: { streakId: string }) {
	const streak = await findStreak(db, streakId);
	const deletedAt = Date.now();
	db.write("UPDATE streaks SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2", deletedAt, streak.id);
	return { undoId: recordUndo(db, { type: "delete", streakId: streak.id, deletedAt }), name: streak.name };
}

export async function setRewardEligible(db: UserWrite, { streakId, rewardEligible }: { streakId: string; rewardEligible: boolean }) {
	const streak = await findStreak(db, streakId);
	if ((streak.reward_eligible === 1) === rewardEligible) return;
	if (rewardEligible && rewardedCount(await listActiveStreaks(db)) >= MAX_REWARD_STREAKS) {
		throw new AppError("REWARD_STREAK_LIMIT", `Only ${MAX_REWARD_STREAKS} streaks can earn rewards`);
	}
	await update(db, streakId, "reward_eligible", rewardEligible ? 1 : 0);
}
