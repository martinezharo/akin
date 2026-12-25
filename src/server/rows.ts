/** The rows operations read, and the reads more than one of them needs. */
import { CheckInIndex } from "@/domain/streaks/check-in-index";
import { addLocalDays } from "./dates";
import { AppError } from "./errors";
import type { Reader, UserWrite } from "./store";

export type ProfileRow = {
	id: string;
	user_id: string;
	username: string | null;
	pet_skin: string | null;
	pet_hair: string | null;
	owned_pet_skins: string | null;
	time_zone: string | null;
	last_reviewed_on: string;
	recent_icons: string;
	imported_local_data_at: number | null;
};

export type WalletRow = { balance: number; lifetime_earned: number; xp: number };

export type StreakRow = {
	id: string;
	client_id: string;
	name: string;
	icon: string;
	days: number;
	created_on: string;
	reward_eligible: number;
	deleted_at: number | null;
};

export const getProfile = (db: Reader) =>
	db.first<ProfileRow>("SELECT * FROM profiles WHERE user_id = ?", db.user.id);

export const getWallet = (db: Reader) =>
	db.first<WalletRow>("SELECT * FROM wallets WHERE user_id = ?", db.user.id);

export async function requireProfile(db: Reader): Promise<ProfileRow> {
	const profile = await getProfile(db);
	if (!profile) throw new Error("Profile missing for authenticated user");
	return profile;
}

export const listActiveStreaks = (db: Reader) =>
	db.all<StreakRow>(
		"SELECT * FROM streaks WHERE user_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at",
		db.user.id,
	);

export async function findStreak(db: Reader, clientId: string): Promise<StreakRow> {
	const streak = await db.first<StreakRow>(
		"SELECT * FROM streaks WHERE user_id = ? AND client_id = ? AND deleted_at IS NULL",
		db.user.id,
		clientId,
	);
	if (!streak) throw new AppError("STREAK_NOT_FOUND", "Streak not found");
	return streak;
}

/** Every check-in in an inclusive range of days, by the streak's own id. */
export async function loadCheckInIndex(db: Reader, from: string, to: string): Promise<CheckInIndex> {
	const rows = await db.all<{ streak_id: string; local_date: string }>(
		"SELECT streak_id, local_date FROM check_ins WHERE user_id = ? AND local_date BETWEEN ? AND ?",
		db.user.id,
		from,
		to,
	);
	return new CheckInIndex(rows.map((row) => [row.streak_id, row.local_date] as const));
}

/**
 * Moves the review marker over the days that need no question: those every
 * streak of the time was completed on.
 */
export async function advanceFullyCheckedDays(
	db: UserWrite,
	lastReviewedOn: string,
	today: string,
	streaks: readonly StreakRow[],
): Promise<void> {
	if (lastReviewedOn >= today) return;
	const checkedIn = await loadCheckInIndex(db, lastReviewedOn, today);
	let reviewed = lastReviewedOn;
	for (let inspected = 0; inspected < 366; inspected += 1) {
		const day = addLocalDays(reviewed, 1);
		if (day >= today) break;
		if (!streaks.every((streak) => streak.created_on > day || checkedIn.has(streak.id, day))) break;
		reviewed = day;
	}
	if (reviewed !== lastReviewedOn) {
		db.write("UPDATE profiles SET last_reviewed_on = ?, updated_at = ? WHERE user_id = ?", reviewed, Date.now(), db.user.id);
	}
}
