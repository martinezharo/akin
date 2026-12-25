import { getCloudflareContext } from "@opennextjs/cloudflare";
import { handleTelemetry, type TelemetryDataset } from "@/lib/telemetry-server";

/** Anonymous visit events (src/lib/telemetry.ts): whether there is a session cookie, never whose. */
export async function POST(request: Request) {
	let dataset: TelemetryDataset | undefined;
	try {
		dataset = getCloudflareContext().env.TELEMETRY;
	} catch {
		// Outside the Worker there is nowhere to count.
	}
	const member = request.headers.get("Cookie")?.includes("better-auth.session_token=");
	return handleTelemetry(request, dataset, member ? "member" : "guest");
}
