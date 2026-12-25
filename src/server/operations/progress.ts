import { canRewardCompletion, rewardedDayLimit } from "@/domain/rewards/reward-rules";
import { addLocalDays, assertCurrentLocalDate, assertLocalDate, assertLocalDates } from "../dates";
import { AppError } from "../errors";
import { findStreak, listActiveStreaks, loadCheckInIndex, requireProfile, type StreakRow } from "../rows";
import { newId, type UserWrite } from "../store";
import { findReviewUndo, type ProgressUndo, readProgress, recordUndo, type UndoRow, type UndoSnapshot } from "../undo";

const REVIEW_GAP_BATCH_DAYS = 30;

type Answer = { streakId: string; completed: boolean };

/** The check-ins and coins one operation makes, written as a statement each however many there are. */
class Progress {
	readonly undo: ProgressUndo = { type: "progress", streaks: [], checkInIds: [], ledgerIds: [] };
	private readonly checkIns: object[] = [];
	private readonly ledger: object[] = [];

	constructor(
		private readonly db: UserWrite,
		private readonly source: "today" | "review",
	) {}

	get coins() {
		return this.ledger.length;
	}

	complete(streak: StreakRow, day: string, reward: boolean): void {
		const checkInId = newId();
		this.checkIns.push({ id: checkInId, streak: streak.id, day });
		this.undo.checkInIds.push(checkInId);
		if (!reward) return;
		const id = newId();
		this.ledger.push({ id, checkIn: checkInId, streak: streak.id, day });
		this.undo.ledgerIds.push(id);
	}

	setDays(streak: StreakRow, days: number): void {
		this.undo.streaks.push({ streakId: streak.id, daysBefore: streak.days, daysAfter: days });
	}

	save(): void {
		const { db } = this;
		const now = Date.now();
		if (this.checkIns.length) {
			db.write(
				`INSERT INTO check_ins (id, user_id, streak_id, local_date, completed_at, source)
				 SELECT value ->> 'id', ?1, value ->> 'streak', value ->> 'day', ?2, ?3 FROM json_each(?4)`,
				db.user.id, now, this.source, JSON.stringify(this.checkIns),
			);
		}
		if (this.ledger.length) {
			db.write(
				`INSERT INTO coin_ledger (id, user_id, check_in_id, streak_id, local_date, amount, created_at)
				 SELECT value ->> 'id', ?1, value ->> 'checkIn', value ->> 'streak', value ->> 'day', 1, ?2 FROM json_each(?3)`,
				db.user.id, now, JSON.stringify(this.ledger),
			);
			db.write(
				"UPDATE wallets SET balance = balance + ?1, lifetime_earned = lifetime_earned + ?1, xp = xp + ?1, updated_at = ?2 WHERE user_id = ?3",
				this.ledger.length, now, db.user.id,
			);
		}
		if (this.undo.streaks.length) {
			db.write(
				`UPDATE streaks SET updated_at = ?1, days = (SELECT value ->> 'daysAfter' FROM json_each(?2) WHERE value ->> 'streakId' = streaks.id)
				 WHERE user_id = ?3 AND id IN (SELECT value ->> 'streakId' FROM json_each(?2))`,
				now, JSON.stringify(this.undo.streaks), db.user.id,
			);
		}
	}
}

const answersByStreak = (answers: Answer[]) => new Map(answers.map((item) => [item.streakId, item.completed]));

function finishReview(db: UserWrite, progress: Progress, before: string, after: string, sessionId: string, existing: UndoRow | null) {
	progress.save();
	db.write("UPDATE profiles SET last_reviewed_on = ?, updated_at = ? WHERE user_id = ?", after, Date.now(), db.user.id);
	const undoId = recordUndo(db, { ...progress.undo, review: { before, after } }, { sessionId, existing });
	return { undoId, coinsAwarded: progress.coins };
}

export async function completeToday(db: UserWrite, { streakId, today }: { streakId: string; today: string }) {
	const profile = await requireProfile(db);
	assertCurrentLocalDate(today, profile.time_zone ?? "UTC");
	const streak = await findStreak(db, streakId);
	if (streak.created_on > today) throw new AppError("INVALID_DATE", "Streak did not exist yet");
	if ((await loadCheckInIndex(db, today, today)).has(streak.id, today)) {
		return { completed: false, coinsAwarded: 0, undoId: null, name: streak.name };
	}
	const progress = new Progress(db, "today");
	progress.complete(streak, today, streak.reward_eligible === 1 && canRewardCompletion(streak.created_on, today));
	progress.setDays(streak, streak.days + 1);
	progress.save();
	return { completed: true, coinsAwarded: progress.coins, undoId: recordUndo(db, progress.undo), name: streak.name };
}

export async function resolveDay(
	db: UserWrite,
	{ day, today, answers: given, reviewSessionId }: { day: string; today: string; answers: Answer[]; reviewSessionId: string },
) {
	assertLocalDate(day);
	const [profile, streaks, existing] = await Promise.all([
		requireProfile(db),
		listActiveStreaks(db),
		findReviewUndo(db, reviewSessionId),
	]);
	assertCurrentLocalDate(today, profile.time_zone ?? "UTC");
	if (day !== addLocalDays(profile.last_reviewed_on, 1) || day >= today) {
		throw new AppError("INVALID_REVIEW_DAY", "Review day is out of sequence");
	}
	const answers = answersByStreak(given);
	const checkedIn = await loadCheckInIndex(db, day, day);
	const progress = new Progress(db, "review");
	for (const streak of streaks) {
		if (streak.created_on > day || checkedIn.has(streak.id, day)) continue;
		if (answers.get(streak.client_id) === true) {
			progress.complete(streak, day, streak.reward_eligible === 1 && canRewardCompletion(streak.created_on, day));
			progress.setDays(streak, streak.days + 1);
		} else {
			progress.setDays(streak, 0);
		}
	}
	return finishReview(db, progress, profile.last_reviewed_on, day, reviewSessionId, existing);
}

/** Coins each streak already earned in this review: its cap holds over every batch of the gap. */
async function coinsInReview(db: UserWrite, existing: UndoRow | null): Promise<Map<string, number>> {
	const ledgerIds = readProgress(existing)?.ledgerIds ?? [];
	if (ledgerIds.length === 0) return new Map();
	const rows = await db.all<{ streak_id: string; coins: number }>(
		`SELECT streak_id, SUM(amount) AS coins FROM coin_ledger
		 WHERE user_id = ? AND id IN (SELECT value FROM json_each(?)) GROUP BY streak_id`,
		db.user.id, JSON.stringify(ledgerIds),
	);
	return new Map(rows.map((row) => [row.streak_id, row.coins]));
}

export async function resolveGap(
	db: UserWrite,
	{ days, today, answers: given, reviewSessionId }: { days: string[]; today: string; answers: Answer[]; reviewSessionId: string },
) {
	assertLocalDates(days, REVIEW_GAP_BATCH_DAYS);
	const [profile, streaks, existing] = await Promise.all([
		requireProfile(db),
		listActiveStreaks(db),
		findReviewUndo(db, reviewSessionId),
	]);
	assertCurrentLocalDate(today, profile.time_zone ?? "UTC");
	const lastReviewable = addLocalDays(today, -1);
	const lastDay = days.at(-1)!;
	if (
		(!existing && addLocalDays(profile.last_reviewed_on, 4) > lastReviewable) ||
		days[0] !== addLocalDays(profile.last_reviewed_on, 1) ||
		lastDay > lastReviewable
	) {
		throw new AppError("INVALID_REVIEW_GAP", "Review gap is out of sequence");
	}
	const [coins, checkedIn] = await Promise.all([
		coinsInReview(db, existing),
		loadCheckInIndex(db, days[0]!, lastDay),
	]);
	const answers = answersByStreak(given);
	const progress = new Progress(db, "review");
	for (const streak of streaks) {
		const unresolved = days.filter((day) => streak.created_on <= day && !checkedIn.has(streak.id, day));
		if (unresolved.length === 0) continue;
		if (answers.get(streak.client_id) !== true) {
			progress.setDays(streak, 0);
			continue;
		}
		let earned = coins.get(streak.id) ?? 0;
		for (const day of unresolved) {
			const reward =
				streak.reward_eligible === 1 &&
				canRewardCompletion(streak.created_on, day) &&
				earned < rewardedDayLimit(days.length);
			progress.complete(streak, day, reward);
			if (reward) earned += 1;
		}
		progress.setDays(streak, streak.days + unresolved.length);
	}
	return finishReview(db, progress, profile.last_reviewed_on, lastDay, reviewSessionId, existing);
}

/** Takes back only what the action did: anything changed since stays as it is. */
export async function undo(db: UserWrite, { undoId }: { undoId: string }) {
	const now = Date.now();
	const record = await db.first<UndoRow>("SELECT * FROM undo_records WHERE id = ? AND user_id = ?", undoId, db.user.id);
	if (!record || record.used_at !== null || record.expires_at < now) {
		throw new AppError("UNDO_EXPIRED", "Undo is no longer available");
	}
	const snapshot = JSON.parse(record.snapshot) as UndoSnapshot;
	if (snapshot.type === "delete") {
		db.write(
			"UPDATE streaks SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at = ?",
			now, snapshot.streakId, db.user.id, snapshot.deletedAt,
		);
	} else {
		const ledgerIds = JSON.stringify(snapshot.ledgerIds);
		db.write(
			`UPDATE streaks SET updated_at = ?1, days = u.before
			 FROM (SELECT value ->> 'streakId' AS id, value ->> 'daysBefore' AS before, value ->> 'daysAfter' AS after FROM json_each(?2)) AS u
			 WHERE streaks.id = u.id AND streaks.user_id = ?3 AND streaks.days = u.after`,
			now, JSON.stringify(snapshot.streaks), db.user.id,
		);
		const coins = await db.first<{ total: number }>(
			"SELECT COALESCE(SUM(amount), 0) AS total FROM coin_ledger WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))",
			db.user.id, ledgerIds,
		);
		if (coins?.total) {
			db.write(
				`UPDATE wallets SET balance = MAX(0, balance - ?1), lifetime_earned = MAX(0, lifetime_earned - ?1), xp = MAX(0, xp - ?1), updated_at = ?2
				 WHERE user_id = ?3`,
				coins.total, now, db.user.id,
			);
		}
		db.write("DELETE FROM coin_ledger WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))", db.user.id, ledgerIds);
		db.write("DELETE FROM check_ins WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))", db.user.id, JSON.stringify(snapshot.checkInIds));
		if (snapshot.review) {
			db.write(
				"UPDATE profiles SET last_reviewed_on = ?, updated_at = ? WHERE user_id = ? AND last_reviewed_on = ?",
				snapshot.review.before, now, db.user.id, snapshot.review.after,
			);
		}
	}
	db.write("UPDATE undo_records SET used_at = ? WHERE id = ?", now, record.id);
}
