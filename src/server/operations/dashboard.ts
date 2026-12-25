import { getProfile, getWallet, listActiveStreaks } from "../rows";
import type { Reader } from "../store";

/** Everything the tracker draws: the streaks, and the check-ins since the last reviewed day. */
export async function get(db: Reader) {
	const [profile, wallet, streaks] = await Promise.all([getProfile(db), getWallet(db), listActiveStreaks(db)]);
	if (!profile || !wallet) return null;
	const checkIns = await db.all<{ streakId: string; completedOn: string; completedAt: number }>(
		`SELECT s.client_id AS streakId, c.local_date AS completedOn, c.completed_at AS completedAt
		 FROM check_ins c JOIN streaks s ON s.id = c.streak_id
		 WHERE c.user_id = ? AND c.local_date >= ? AND s.deleted_at IS NULL ORDER BY c.local_date`,
		db.user.id, profile.last_reviewed_on,
	);
	return {
		user: { ...db.user, username: profile.username },
		lastReviewedOn: profile.last_reviewed_on,
		recentIcons: JSON.parse(profile.recent_icons) as string[],
		streaks: streaks.map((streak) => ({
			id: streak.client_id,
			name: streak.name,
			icon: streak.icon,
			days: streak.days,
			createdOn: streak.created_on,
			rewardEligible: streak.reward_eligible === 1,
		})),
		checkIns,
		wallet: { balance: wallet.balance, lifetimeEarned: wallet.lifetime_earned, xp: wallet.xp },
	};
}
