import type { LocalStore, QueryResult } from "@/lib/rpc";

type Dashboard = NonNullable<QueryResult<"dashboard.get">>;
type DashboardStreak = Dashboard["streaks"][number];

/**
 * Applies a change to the cached dashboard so the UI moves on the same frame as
 * the tap, before the mutation reaches the server. It is dropped
 * once the server's own answer lands, so the patch only has to
 * predict the common case, never guard against every rejection.
 */
export function patchDashboard(
	localStore: LocalStore,
	patch: (dashboard: Dashboard) => Dashboard,
) {
	const dashboard = localStore.get("dashboard.get", {});
	if (!dashboard) return;
	localStore.set("dashboard.get", {}, patch(dashboard));
}

export function patchDashboardStreak(
	localStore: LocalStore,
	streakId: string,
	patch: (streak: DashboardStreak) => DashboardStreak,
) {
	patchDashboard(localStore, (dashboard) => ({
		...dashboard,
		streaks: dashboard.streaks.map((streak) =>
			streak.id === streakId ? patch(streak) : streak,
		),
	}));
}

/** Mirrors `progress.completeToday`: one check-in and one day on the counter. */
export function completeTodayOptimistically(
	localStore: LocalStore,
	{ streakId, today }: { streakId: string; today: string },
) {
	patchDashboard(localStore, (dashboard) => {
		const streak = dashboard.streaks.find((candidate) => candidate.id === streakId);
		const alreadyCompleted = dashboard.checkIns.some(
			(checkIn) => checkIn.streakId === streakId && checkIn.completedOn === today,
		);
		if (!streak || alreadyCompleted || streak.createdOn > today) return dashboard;

		return {
			...dashboard,
			streaks: dashboard.streaks.map((candidate) =>
				candidate.id === streakId
					? { ...candidate, days: candidate.days + 1 }
					: candidate,
			),
			checkIns: [
				...dashboard.checkIns,
				{ streakId, completedOn: today, completedAt: Date.now() },
			],
		};
	});
}

/** Mirrors `streaks.remove`: the streak leaves the list right away. */
export function removeStreakOptimistically(
	localStore: LocalStore,
	{ streakId }: { streakId: string },
) {
	patchDashboard(localStore, (dashboard) => ({
		...dashboard,
		streaks: dashboard.streaks.filter((streak) => streak.id !== streakId),
		checkIns: dashboard.checkIns.filter((checkIn) => checkIn.streakId !== streakId),
	}));
}

export const updateIconOptimistically = (localStore: LocalStore, { streakId, icon }: { streakId: string; icon: string }) =>
	patchDashboardStreak(localStore, streakId, (streak) => ({ ...streak, icon }));

export const renameOptimistically = (localStore: LocalStore, { streakId, name }: { streakId: string; name: string }) =>
	patchDashboardStreak(localStore, streakId, (streak) => ({ ...streak, name }));

export const adjustDaysOptimistically = (localStore: LocalStore, { streakId, days }: { streakId: string; days: number }) =>
	patchDashboardStreak(localStore, streakId, (streak) => ({ ...streak, days }));
