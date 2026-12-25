import { getCloudflareContext } from "@opennextjs/cloudflare";
import { sessionUser } from "@/server/auth";
import { handleRpc, isRpcRequest, type RpcRequest } from "@/server/rpc";

const MAX_BODY = 100_000;
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export async function POST(request: Request) {
	// The session cookie rides along on other sites' requests too.
	if (request.headers.get("Origin") !== new URL(request.url).origin) return Response.json({ error: "Forbidden" }, { status: 403 });
	const text = await request.text();
	let body: unknown;
	try {
		body = text.length <= MAX_BODY ? JSON.parse(text) : null;
	} catch {
		body = null;
	}
	if (!isRpcRequest(body)) return Response.json({ error: "Invalid request" }, { status: 400 });
	const { env } = getCloudflareContext();
	const user = await sessionUser(env, request.headers);
	return Response.json(await handleRpc(env.DB, user, body as RpcRequest), NO_STORE);
}
