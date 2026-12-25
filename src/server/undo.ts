import type { UserWrite } from "./store";
import { newId } from "./store";

export const UNDO_WINDOW_MS = 30_000;
/** A review keeps adding days to its record, so a record outlives its window by this much. */
const KEPT_AFTER_EXPIRY_MS = 60 * 60_000;

export type ProgressUndo = {
	type: "progress";
	streaks: Array<{ streakId: string; daysBefore: number; daysAfter: number }>;
	checkInIds: string[];
	ledgerIds: string[];
	review?: { before: string; after: string };
};

export type DeleteUndo = { type: "delete"; streakId: string; deletedAt: number };

export type UndoSnapshot = ProgressUndo | DeleteUndo;

export type UndoRow = { id: string; snapshot: string; expires_at: number; used_at: number | null };

/** One undo for a whole review: the state before its first day, and after its last. */
export function mergeProgressUndo(previous: ProgressUndo, next: ProgressUndo): ProgressUndo {
	const latest = new Map(next.streaks.map((item) => [item.streakId, item]));
	const known = new Set(previous.streaks.map((item) => item.streakId));
	return {
		type: "progress",
		streaks: [
			...previous.streaks.map((item) => ({
				...item,
				daysAfter: latest.get(item.streakId)?.daysAfter ?? item.daysAfter,
			})),
			...next.streaks.filter((item) => !known.has(item.streakId)),
		],
		checkInIds: [...previous.checkInIds, ...next.checkInIds],
		ledgerIds: [...previous.ledgerIds, ...next.ledgerIds],
		review: next.review
			? { before: previous.review?.before ?? next.review.before, after: next.review.after }
			: previous.review,
	};
}

export const findReviewUndo = (db: UserWrite, sessionId: string) =>
	db.first<UndoRow>("SELECT * FROM undo_records WHERE user_id = ? AND session_id = ?", db.user.id, sessionId);

export function readProgress(row: UndoRow | null): ProgressUndo | null {
	const snapshot = row && (JSON.parse(row.snapshot) as UndoSnapshot);
	return snapshot?.type === "progress" ? snapshot : null;
}

/** Records how to undo what this write does, sweeping the records nobody can use any more. */
export function recordUndo(
	db: UserWrite,
	snapshot: UndoSnapshot,
	review?: { sessionId: string; existing: UndoRow | null },
): string {
	const now = Date.now();
	const previous = readProgress(review?.existing ?? null);
	const merged = previous && snapshot.type === "progress" ? mergeProgressUndo(previous, snapshot) : snapshot;
	const id = review?.existing?.id ?? newId();
	db.write("DELETE FROM undo_records WHERE expires_at < ? AND id != ?", now - KEPT_AFTER_EXPIRY_MS, id);
	db.write(
		`INSERT INTO undo_records (id, user_id, session_id, snapshot, expires_at) VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET snapshot = excluded.snapshot, expires_at = excluded.expires_at`,
		id,
		db.user.id,
		review?.sessionId ?? null,
		JSON.stringify(merged),
		now + UNDO_WINDOW_MS,
	);
	return id;
}
