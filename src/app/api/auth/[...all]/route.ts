import { getCloudflareContext } from "@opennextjs/cloudflare";
import { createAuth } from "@/server/auth";

const handler = (request: Request) => createAuth(getCloudflareContext().env).handler(request);

export { handler as GET, handler as POST };
