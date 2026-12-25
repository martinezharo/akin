/**
 * What Akin counts about its visits (src/lib/telemetry.ts sends,
 * src/lib/telemetry-server.ts writes): never a goal's name, only that one was
 * made or kept.
 */
export const TELEMETRY_EVENTS = [
	"visit", "returned", "engaged", "session", "leave",
	// The tracker, once per visit; `detail` is `guest` or `member`.
	"app_opened",
	// The account-free demo, once per visit.
	"demo_opened",
	"streak_created",
	// A streak was completed for today.
	"check_in",
] as const;

export type TelemetryEvent = (typeof TELEMETRY_EVENTS)[number];
