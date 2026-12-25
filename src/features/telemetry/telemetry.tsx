"use client";

import { useEffect } from "react";
import type { TelemetryEvent } from "@/domain/telemetry/telemetry-events";
import { startTelemetry, track } from "@/lib/telemetry";
import type { StreaksController } from "@/features/streaks/app/use-streaks-controller";

/** Counts the visit, on every page (src/lib/telemetry.ts). */
export function Telemetry() {
	useEffect(startTelemetry, []);
	return null;
}

/** Report, once per visit, that a screen was opened. */
export function useTrackOpened(event: TelemetryEvent, detail?: string) {
	useEffect(() => track(event, { detail, oncePerVisit: true }), [event, detail]);
}

/** The controller of a real tracker, guest or signed in; the demo's is never counted. */
export function withTelemetry(controller: StreaksController): StreaksController {
	return {
		...controller,
		create: (...args) => {
			track("streak_created");
			return controller.create(...args);
		},
		completeToday: (streakId) => {
			if (!controller.completedTodayStreakIds.includes(streakId)) track("check_in");
			controller.completeToday(streakId);
		},
	};
}
