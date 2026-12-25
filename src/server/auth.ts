import { betterAuth, type BetterAuthOptions } from "better-auth";

export type AuthUser = { id: string; name: string; email: string };

type AuthEnv = {
	DB: D1Database;
	SITE_URL: string;
	/** Unset on previews and fresh checkouts, which then only have guests. */
	BETTER_AUTH_SECRET?: string;
	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
};

export function authOptions(env: AuthEnv) {
	return {
		database: env.DB,
		baseURL: env.SITE_URL,
		secret: env.BETTER_AUTH_SECRET,
		socialProviders: {
			github: { clientId: env.GITHUB_CLIENT_ID ?? "", clientSecret: env.GITHUB_CLIENT_SECRET ?? "" },
		},
	} satisfies BetterAuthOptions;
}

/** Built per request: the bindings it needs only exist inside one. */
const createAuth = (env: AuthEnv) => betterAuth(authOptions(env));

/** Better Auth's own endpoints. Without a secret nobody is signed in, and nobody can be. */
export async function handleAuth(env: AuthEnv, request: Request): Promise<Response> {
	if (env.BETTER_AUTH_SECRET) return await createAuth(env).handler(request);
	return new URL(request.url).pathname.endsWith("/get-session")
		? Response.json(null)
		: Response.json({ message: "Accounts are not set up here" }, { status: 503 });
}

export async function sessionUser(env: AuthEnv, headers: Headers): Promise<AuthUser | null> {
	if (!env.BETTER_AUTH_SECRET) return null;
	const session = await createAuth(env).api.getSession({ headers });
	return session && { id: session.user.id, name: session.user.name, email: session.user.email };
}
