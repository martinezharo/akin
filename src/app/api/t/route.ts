import { getCloudflareContext } from "@opennextjs/cloudflare";
import { handleTelemetry, type TelemetryDataset } from "@/lib/telemetry-server";

/** Anonymous visit events (src/lib/telemetry.ts): whether there is a session cookie, never whose. */
export async function POST(request: Request) {
	let dataset: TelemetryDataset | undefined;
	let country: unknown;
	try {
		// OpenNext rebuilds the request without its `cf`, which only the context keeps.
		const { env, cf } = getCloudflareContext();
		dataset = env.TELEMETRY;
		country = cf?.country;
	} catch {
		// Outside the Worker there is nowhere to count.
	}
	const member = request.headers.get("Cookie")?.includes("better-auth.session_token=");
	return handleTelemetry(request, dataset, member ? "member" : "guest", country);
}
