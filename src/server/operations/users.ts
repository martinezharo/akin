import { normalizeUsername, USERNAME_ERROR_CODES, USERNAME_PATTERN } from "@/domain/account/username";
import { DEFAULT_PET_HAIR_ID, DEFAULT_PET_SKIN_ID } from "@/domain/pet/pet-catalog";
import { MAX_REWARD_STREAKS } from "@/domain/rewards/reward-rules";
import { assertCurrentLocalDate, isLocalDate } from "../dates";
import { AppError } from "../errors";
import { advanceFullyCheckedDays, getProfile, getWallet, listActiveStreaks, type ProfileRow } from "../rows";
import { newId, type Reader, type UserWrite } from "../store";
import { clampDays, MAX_RECENT_ICONS, tidyIcon, tidyName } from "./streaks";

const STARTING_COINS = 20;
const MAX_IMPORTED_STREAKS = 100;
const MAX_IMPORTED_CHECK_INS = 50;

type Clock = { today: string; timeZone: string };

export async function current(db: Reader) {
	const profile = await getProfile(db);
	return {
		...db.user,
		username: profile?.username ?? null,
		isReady: profile !== null,
		needsLocalImport: (profile?.imported_local_data_at ?? null) === null,
	};
}

/**
 * Username plus reward balances, for screens that only show the account header:
 * without the streaks and check-ins the dashboard carries.
 */
export async function identity(db: Reader) {
	const [profile, wallet] = await Promise.all([getProfile(db), getWallet(db)]);
	return profile && { username: profile.username, balance: wallet?.balance ?? 0, xp: wallet?.xp ?? 0 };
}

/** The account's profile and wallet, made on its first visit and kept in the time zone it is used from. */
async function ensureState(db: UserWrite, { today, timeZone }: Clock): Promise<ProfileRow> {
	const now = Date.now();
	const [existing, wallet] = await Promise.all([getProfile(db), getWallet(db)]);
	if (!wallet) {
		db.write(
			"INSERT INTO wallets (user_id, balance, lifetime_earned, xp, updated_at) VALUES (?1, ?2, ?2, 0, ?3)",
			db.user.id, STARTING_COINS, now,
		);
	}
	if (existing) {
		if (existing.time_zone !== timeZone) {
			db.write("UPDATE profiles SET time_zone = ?, updated_at = ? WHERE user_id = ?", timeZone, now, db.user.id);
		}
		return { ...existing, time_zone: timeZone };
	}
	const profile: ProfileRow = {
		id: newId(),
		user_id: db.user.id,
		username: null,
		pet_skin: DEFAULT_PET_SKIN_ID,
		pet_hair: DEFAULT_PET_HAIR_ID,
		owned_pet_skins: JSON.stringify([DEFAULT_PET_SKIN_ID]),
		time_zone: timeZone,
		last_reviewed_on: today,
		recent_icons: "[]",
		imported_local_data_at: null,
	};
	db.write(
		`INSERT INTO profiles (id, user_id, display_name, email, pet_skin, pet_hair, owned_pet_skins, time_zone, last_reviewed_on, recent_icons, created_at, updated_at)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)`,
		profile.id, profile.user_id, db.user.name, db.user.email, profile.pet_skin, profile.pet_hair, profile.owned_pet_skins,
		timeZone, today, profile.recent_icons, now,
	);
	return profile;
}

export async function ensure(db: UserWrite, clock: Clock) {
	assertCurrentLocalDate(clock.today, clock.timeZone);
	const profile = await ensureState(db, clock);
	await advanceFullyCheckedDays(db, profile.last_reviewed_on, clock.today, await listActiveStreaks(db));
}

export async function setUsername(
	db: UserWrite,
	{ username: raw, today, timeZone }: { username: string; today?: string; timeZone?: string },
) {
	if (!(await getProfile(db))) {
		if (!today || !timeZone) throw new AppError(USERNAME_ERROR_CODES.profileNotReady, USERNAME_ERROR_CODES.profileNotReady);
		assertCurrentLocalDate(today, timeZone);
		await ensureState(db, { today, timeZone });
	}
	const username = normalizeUsername(raw);
	if (!USERNAME_PATTERN.test(username)) throw new AppError(USERNAME_ERROR_CODES.invalid, USERNAME_ERROR_CODES.invalid);
	const taken = new AppError(USERNAME_ERROR_CODES.taken, USERNAME_ERROR_CODES.taken);
	if (await db.first("SELECT 1 FROM profiles WHERE username = ? AND user_id != ?", username, db.user.id)) throw taken;
	db.ifTaken("profiles.username", taken);
	db.write("UPDATE profiles SET username = ?, updated_at = ? WHERE user_id = ?", username, Date.now(), db.user.id);
	return { username };
}

/*
 * Bringing over what a guest kept in their browser takes several calls, each
 * safe to repeat. One unusable record must not cost the rest of the history,
 * so broken ones are dropped rather than thrown on: only the last call marks
 * the account as imported, and an import that throws starts over at every
 * sign-in.
 */

type LocalStreak = { clientId: string; name: string; icon: string; days: number; createdOn: string };

export async function prepareLocalImport(db: UserWrite, { today, timeZone, streaks }: Clock & { streaks: LocalStreak[] }) {
	assertCurrentLocalDate(today, timeZone);
	const profile = await ensureState(db, { today, timeZone });
	if (profile.imported_local_data_at !== null) return { ready: false };
	if (streaks.length > MAX_IMPORTED_STREAKS) throw new AppError("IMPORT_TOO_LARGE", "Too many streaks to import");
	const rows = streaks.flatMap((streak, index) => {
		const name = tidyName(streak.name)?.slice(0, 80);
		if (!name || !isLocalDate(streak.createdOn)) return [];
		return [{
			id: newId(),
			clientId: streak.clientId,
			name,
			icon: tidyIcon(streak.icon)?.slice(0, 32) ?? "✨",
			days: clampDays(streak.days),
			createdOn: streak.createdOn,
			rewarded: index < MAX_REWARD_STREAKS ? 1 : 0,
			index,
		}];
	});
	db.write(
		`INSERT INTO streaks (id, user_id, client_id, name, icon, days, created_on, reward_eligible, sort_order, created_at, updated_at)
		 SELECT value ->> 'id', ?1, value ->> 'clientId', value ->> 'name', value ->> 'icon', value ->> 'days', value ->> 'createdOn',
		        value ->> 'rewarded', value ->> 'index', ?2, ?2 FROM json_each(?3) WHERE true
		 ON CONFLICT (user_id, client_id) DO NOTHING`,
		db.user.id, Date.now(), JSON.stringify(rows),
	);
	return { ready: true };
}

export async function importLocalCheckIns(
	db: UserWrite,
	{ today, timeZone, checkIns }: Clock & { checkIns: Array<{ streakId: string; completedOn: string }> },
) {
	assertCurrentLocalDate(today, timeZone);
	if (checkIns.length > MAX_IMPORTED_CHECK_INS) throw new AppError("IMPORT_TOO_LARGE", "Check-in import batch is too large");
	const profile = await getProfile(db);
	if (!profile || profile.imported_local_data_at !== null) return;
	const rows = checkIns
		.filter((checkIn) => isLocalDate(checkIn.completedOn) && checkIn.completedOn <= today)
		.map((checkIn) => ({ id: newId(), clientId: checkIn.streakId, day: checkIn.completedOn }));
	db.write(
		`INSERT INTO check_ins (id, user_id, streak_id, local_date, completed_at, source)
		 SELECT value ->> 'id', ?1, s.id, value ->> 'day', ?2, 'import' FROM json_each(?3)
		 JOIN streaks s ON s.user_id = ?1 AND s.client_id = value ->> 'clientId' AND s.deleted_at IS NULL AND s.created_on <= value ->> 'day'
		 WHERE true ON CONFLICT (streak_id, local_date) DO NOTHING`,
		db.user.id, Date.now(), JSON.stringify(rows),
	);
}

export async function finishLocalImport(
	db: UserWrite,
	{ today, timeZone, lastReviewedOn, recentIcons }: Clock & { lastReviewedOn: string; recentIcons: string[] },
) {
	assertCurrentLocalDate(today, timeZone);
	const profile = await getProfile(db);
	if (!profile || profile.imported_local_data_at !== null) return { imported: false };
	// A malformed review marker only costs a review prompt.
	const reviewedOn = isLocalDate(lastReviewedOn) && lastReviewedOn <= today ? lastReviewedOn : today;
	const icons = recentIcons.slice(0, MAX_RECENT_ICONS).flatMap((icon) => tidyIcon(icon)?.slice(0, 32) ?? []);
	db.write(
		"UPDATE profiles SET last_reviewed_on = ?1, time_zone = ?2, recent_icons = ?3, imported_local_data_at = ?4, updated_at = ?4 WHERE user_id = ?5",
		reviewedOn, timeZone, JSON.stringify(icons), Date.now(), db.user.id,
	);
	await advanceFullyCheckedDays(db, reviewedOn, today, await listActiveStreaks(db));
	return { imported: true };
}
