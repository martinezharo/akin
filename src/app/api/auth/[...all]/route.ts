import { getCloudflareContext } from "@opennextjs/cloudflare";
import { handleAuth } from "@/server/auth";

const handler = (request: Request) => handleAuth(getCloudflareContext().env, request);

export { handler as GET, handler as POST };
