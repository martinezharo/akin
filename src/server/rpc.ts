/**
 * Every operation the client can call (src/lib/rpc), by name. Queries only
 * read; mutations run as one atomic write (./store.ts).
 */
import * as dashboard from "./operations/dashboard";
import * as friendships from "./operations/friendships";
import * as pet from "./operations/pet";
import * as progress from "./operations/progress";
import * as streaks from "./operations/streaks";
import * as users from "./operations/users";
import type { AuthUser } from "./auth";
import { AppError, unauthenticated } from "./errors";
import { Reader, type UserWrite, writeAsUser } from "./store";
import { array, boolean, number, object, optional, parse, string } from "./validate";

type Operation<Db, Args, Result> = { check: (value: unknown) => value is Args; run: (db: Db, args: Args) => Promise<Result> };

const query = <Args, Result>(check: (value: unknown) => value is Args, run: (db: Reader, args: Args) => Promise<Result>): Operation<Reader, Args, Result> => ({ check, run });
const mutation = <Args, Result>(check: (value: unknown) => value is Args, run: (db: UserWrite, args: Args) => Promise<Result>): Operation<UserWrite, Args, Result> => ({ check, run });

const clock = { today: string, timeZone: string };
const answers = array(object({ streakId: string, completed: boolean }));

export const queries = {
	"dashboard.get": query(object({}), dashboard.get),
	"friendships.list": query(object({ today: string }), friendships.list),
	"friendships.search": query(object({ username: string, today: string }), friendships.search),
	"pet.get": query(object({}), pet.get),
	"users.current": query(object({}), users.current),
	"users.identity": query(object({}), users.identity),
};

export const mutations = {
	"friendships.cancel": mutation(object({ profileId: string }), friendships.cancel),
	"friendships.respond": mutation(object({ requestId: string, accept: boolean }), friendships.respond),
	"friendships.send": mutation(object({ profileId: string }), friendships.send),
	"pet.purchaseSkin": mutation(object({ skinId: string }), pet.purchaseSkin),
	"pet.setHair": mutation(object({ hairId: string }), pet.setHair),
	"progress.completeToday": mutation(object({ streakId: string, today: string }), progress.completeToday),
	"progress.resolveDay": mutation(object({ day: string, today: string, answers, reviewSessionId: string }), progress.resolveDay),
	"progress.resolveGap": mutation(object({ days: array(string), today: string, answers, reviewSessionId: string }), progress.resolveGap),
	"progress.undo": mutation(object({ undoId: string }), progress.undo),
	"streaks.adjustDays": mutation(object({ streakId: string, days: number }), streaks.adjustDays),
	"streaks.create": mutation(object({ clientId: string, name: string, icon: string, createdOn: string }), streaks.create),
	"streaks.rememberIcon": mutation(object({ icon: string }), streaks.rememberIcon),
	"streaks.remove": mutation(object({ streakId: string }), streaks.remove),
	"streaks.rename": mutation(object({ streakId: string, name: string }), streaks.rename),
	"streaks.setRewardEligible": mutation(object({ streakId: string, rewardEligible: boolean }), streaks.setRewardEligible),
	"streaks.updateIcon": mutation(object({ streakId: string, icon: string }), streaks.updateIcon),
	"users.ensure": mutation(object(clock), users.ensure),
	"users.finishLocalImport": mutation(object({ ...clock, lastReviewedOn: string, recentIcons: array(string) }), users.finishLocalImport),
	"users.importLocalCheckIns": mutation(object({ ...clock, checkIns: array(object({ streakId: string, completedOn: string })) }), users.importLocalCheckIns),
	"users.prepareLocalImport": mutation(
		object({ ...clock, streaks: array(object({ clientId: string, name: string, icon: string, days: number, createdOn: string })) }),
		users.prepareLocalImport,
	),
	"users.setUsername": mutation(object({ username: string, today: optional(string), timeZone: optional(string) }), users.setUsername),
};

export type Queries = typeof queries;
export type Mutations = typeof mutations;

export type RpcCall = { name: string; args: unknown };
export type RpcOutcome = { value: unknown } | { error: { code: string; message: string } };
/** One round trip: the change, if any, and then what the screen shows, read after it. */
export type RpcRequest = { mutation?: RpcCall; queries: RpcCall[] };
export type RpcResponse = { mutation?: RpcOutcome; queries: RpcOutcome[] };

const MAX_QUERIES = 20;

async function outcome(run: () => Promise<unknown>): Promise<RpcOutcome> {
	try {
		return { value: (await run()) ?? null };
	} catch (error) {
		if (error instanceof AppError) return { error: { code: error.code, message: error.message } };
		console.error("rpc failed", error);
		return { error: { code: "INTERNAL", message: "Something went wrong" } };
	}
}

function find<T extends object>(operations: T, name: string): T[keyof T] {
	if (!Object.hasOwn(operations, name)) throw new AppError("UNKNOWN_OPERATION", "Unknown operation");
	return operations[name as keyof T];
}

export async function handleRpc(db: D1Database, user: AuthUser | null, request: RpcRequest): Promise<RpcResponse> {
	const signedIn = () => {
		if (!user) throw unauthenticated();
		return user;
	};
	const { mutation: change } = request;
	const changed = change && await outcome(async () => {
		const { check, run } = find(mutations, change.name) as Operation<UserWrite, unknown, unknown>;
		const args = parse(check, change.args);
		return await writeAsUser(db, signedIn(), (write) => run(write, args));
	});
	const read = await Promise.all(request.queries.slice(0, MAX_QUERIES).map((call) => outcome(async () => {
		const { check, run } = find(queries, call.name) as Operation<Reader, unknown, unknown>;
		return await run(new Reader(db, signedIn()), parse(check, call.args));
	})));
	return { ...(changed ? { mutation: changed } : {}), queries: read };
}

const call = object({ name: string, args: (value: unknown): value is unknown => typeof value === "object" });
export const isRpcRequest = object({ mutation: optional(call), queries: array(call) });
