import { DEFAULT_PET_HAIR_ID, DEFAULT_PET_SKIN_ID } from "@/domain/pet/pet-catalog";
import { normalizeUsername } from "@/domain/account/username";
import { WEEKLY_XP_WINDOW_DAYS } from "@/domain/rewards/reward-rules";
import type { FriendRelationship } from "@/features/friends/model/friend-types";
import { addLocalDays, assertLocalDate } from "../dates";
import { AppError } from "../errors";
import { newId, type Reader, type UserWrite } from "../store";

/** Username matches shown for one search. */
const SEARCH_RESULT_LIMIT = 12;

type FriendshipRow = { id: string; requester_id: string; recipient_id: string; status: "pending" | "accepted" };

type PersonRow = {
	id: string;
	username: string;
	petSkin: string;
	petHair: string;
	xp: number;
	weeklyXp: number;
	requestId: string | null;
	requesterId: string | null;
	status: FriendshipRow["status"] | null;
};

/**
 * Everyone with a username, with their friendship with this user if any. XP
 * this week is summed from the ledger, which undo also corrects. Binds: 1 this
 * user, 2 and 3 the week's first and last day, 4 the default skin, 5 the hair.
 */
const PEOPLE = `SELECT p.id, p.username, COALESCE(p.pet_skin, ?4) AS petSkin, COALESCE(p.pet_hair, ?5) AS petHair, COALESCE(w.xp, 0) AS xp,
	(SELECT COALESCE(SUM(amount), 0) FROM coin_ledger l WHERE l.user_id = p.user_id AND l.local_date BETWEEN ?2 AND ?3) AS weeklyXp,
	f.id AS requestId, f.requester_id AS requesterId, f.status`;

const personBinds = (db: Reader, today: string) => {
	assertLocalDate(today);
	return [db.user.id, addLocalDays(today, -(WEEKLY_XP_WINDOW_DAYS - 1)), today, DEFAULT_PET_SKIN_ID, DEFAULT_PET_HAIR_ID] as const;
};

const pairKey = (a: string, b: string) => [a, b].sort().join(":");

function relationship(friendship: { status: string | null; requesterId: string | null }, userId: string): FriendRelationship {
	if (!friendship.status) return "none";
	if (friendship.status === "accepted") return "friends";
	return friendship.requesterId === userId ? "outgoing" : "incoming";
}

function toFriend({ requesterId, status, ...person }: PersonRow, userId: string) {
	return { ...person, relationship: relationship({ requesterId, status }, userId) };
}

export async function search(db: Reader, { username: raw, today }: { username: string; today: string }) {
	const binds = personBinds(db, today);
	const username = normalizeUsername(raw.replace(/^@/, ""));
	if (username.length < 2) return [];
	const rows = await db.all<PersonRow>(
		`${PEOPLE} FROM profiles p LEFT JOIN wallets w ON w.user_id = p.user_id
		 LEFT JOIN friendships f ON (f.requester_id = ?1 AND f.recipient_id = p.user_id) OR (f.recipient_id = ?1 AND f.requester_id = p.user_id)
		 WHERE p.username >= ?6 AND p.username < ?7 AND p.user_id != ?1 ORDER BY p.username LIMIT ${SEARCH_RESULT_LIMIT}`,
		...binds, username, `${username}\uffff`,
	);
	return rows.map((row) => toFriend(row, db.user.id));
}

/** The client says which day it is, as the week on the board is the reader's own. */
export async function list(db: Reader, { today }: { today: string }) {
	const rows = await db.all<PersonRow>(
		`${PEOPLE} FROM friendships f
		 JOIN profiles p ON p.user_id = CASE WHEN f.requester_id = ?1 THEN f.recipient_id ELSE f.requester_id END
		 LEFT JOIN wallets w ON w.user_id = p.user_id
		 WHERE (f.requester_id = ?1 OR f.recipient_id = ?1) AND p.username IS NOT NULL ORDER BY f.created_at`,
		...personBinds(db, today),
	);
	const people = rows.map((row) => toFriend(row, db.user.id));
	const those = (state: FriendRelationship) => people.filter((person) => person.relationship === state);
	return { incoming: those("incoming"), outgoing: those("outgoing"), friends: those("friends") };
}

const recipientOf = (db: Reader, profileId: string) =>
	db.first<{ user_id: string; username: string | null }>("SELECT user_id, username FROM profiles WHERE id = ?", profileId);

export async function send(db: UserWrite, { profileId }: { profileId: string }) {
	const recipient = await recipientOf(db, profileId);
	if (!recipient?.username) throw new AppError("PROFILE_UNAVAILABLE", "That Akin profile is not available.");
	if (recipient.user_id === db.user.id) throw new AppError("SELF_REQUEST", "You cannot send a friend request to yourself.");
	const now = Date.now();
	// Whoever asked first keeps the row, also when both ask at once.
	db.write(
		`INSERT INTO friendships (id, pair_key, requester_id, recipient_id, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?5)
		 ON CONFLICT (pair_key) DO NOTHING`,
		newId(), pairKey(db.user.id, recipient.user_id), db.user.id, recipient.user_id, now,
	);
}

export async function cancel(db: UserWrite, { profileId }: { profileId: string }) {
	const recipient = await recipientOf(db, profileId);
	if (!recipient) return;
	db.write(
		"DELETE FROM friendships WHERE requester_id = ? AND recipient_id = ? AND status = 'pending'",
		db.user.id, recipient.user_id,
	);
}

export async function respond(db: UserWrite, { requestId, accept }: { requestId: string; accept: boolean }) {
	const request = await db.first(
		"SELECT 1 FROM friendships WHERE id = ? AND recipient_id = ? AND status = 'pending'", requestId, db.user.id,
	);
	if (!request) throw new AppError("REQUEST_UNAVAILABLE", "That friend request is no longer available.");
	const mine = "WHERE id = ? AND recipient_id = ? AND status = 'pending'";
	if (accept) db.write(`UPDATE friendships SET status = 'accepted', updated_at = ? ${mine}`, Date.now(), requestId, db.user.id);
	else db.write(`DELETE FROM friendships ${mine}`, requestId, db.user.id);
}
