/**
 * The client's copy of what the server knows.
 *
 * One request is in flight at a time. A mutation carries every query on screen
 * with it, so its result and its effect on the page arrive together, and
 * nothing read before it can overwrite what it changed. Optimistic updates are
 * layers over the server's answers: they show at once and go away when the
 * mutation settles, whichever way it went.
 */
import type { Mutations, Queries, RpcCall, RpcOutcome, RpcRequest, RpcResponse } from "@/server/rpc";

type ArgsOf<O> = O extends { run: (db: never, args: infer A) => unknown } ? A : never;
type ResultOf<O> = O extends { run: (...args: never[]) => Promise<infer R> } ? R : never;

export type QueryName = keyof Queries;
export type QueryArgs<N extends QueryName> = ArgsOf<Queries[N]>;
export type QueryResult<N extends QueryName> = ResultOf<Queries[N]>;
export type MutationName = keyof Mutations;
export type MutationArgs<N extends MutationName> = ArgsOf<Mutations[N]>;
export type MutationResult<N extends MutationName> = ResultOf<Mutations[N]>;

/** What an optimistic update sees and changes. */
export type LocalStore = {
	get<N extends QueryName>(name: N, args: QueryArgs<N>): QueryResult<N> | undefined;
	set<N extends QueryName>(name: N, args: QueryArgs<N>, value: QueryResult<N>): void;
};
export type Optimistic<N extends MutationName> = (store: LocalStore, args: MutationArgs<N>) => void;

export class RpcError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
	}
}

export type Transport = (request: RpcRequest) => Promise<RpcResponse>;

const RETRY_MS = [1_000, 3_000, 10_000, 30_000];

const keyOf = (name: string, args: unknown) => `${name} ${JSON.stringify(args)}`;

function unwrap(outcome: RpcOutcome): unknown {
	if ("error" in outcome) throw new RpcError(outcome.error.code, outcome.error.message);
	return outcome.value;
}

export class RpcClient {
	/** The server's last answers, and the same with the optimistic layers on top. */
	private readonly answers = new Map<string, unknown>();
	private shown = new Map<string, unknown>();
	private readonly layers = new Set<(store: LocalStore) => void>();
	private readonly active = new Map<string, { call: RpcCall; listeners: Set<() => void> }>();
	private queue: Promise<unknown> = Promise.resolve();
	private refreshQueued = false;
	private failures = 0;

	constructor(
		private readonly transport: Transport,
		private readonly onSignedOut: () => void = () => {},
	) {}

	read(key: string): unknown {
		return this.shown.get(key);
	}

	subscribe(call: RpcCall, listener: () => void): () => void {
		const key = keyOf(call.name, call.args);
		let entry = this.active.get(key);
		if (!entry) {
			entry = { call, listeners: new Set() };
			this.active.set(key, entry);
			this.refresh();
		}
		entry.listeners.add(listener);
		return () => {
			entry.listeners.delete(listener);
			if (entry.listeners.size === 0 && this.active.get(key) === entry) this.active.delete(key);
		};
	}

	/** Ask again for everything on screen. Calls made before it starts share one request. */
	refresh(): void {
		if (this.refreshQueued) return;
		this.refreshQueued = true;
		void this.enqueue(async () => {
			this.refreshQueued = false;
			if (this.active.size === 0) return;
			try {
				await this.exchange();
				this.failures = 0;
			} catch {
				const wait = RETRY_MS[Math.min(this.failures, RETRY_MS.length - 1)];
				this.failures += 1;
				setTimeout(() => this.refresh(), wait);
			}
		});
	}

	async mutate<N extends MutationName>(name: N, args: MutationArgs<N>, optimistic?: Optimistic<N>): Promise<MutationResult<N>> {
		const layer = optimistic && ((store: LocalStore) => optimistic(store, args));
		if (layer) {
			this.layers.add(layer);
			this.publish();
		}
		return await this.enqueue(async () => {
			let reached = false;
			try {
				const outcome = await this.exchange({ name, args }, layer);
				reached = true;
				return unwrap(outcome!) as MutationResult<N>;
			} finally {
				if (layer && this.layers.delete(layer)) this.publish();
				// The answer was lost, not necessarily the change.
				if (!reached) this.refresh();
			}
		});
	}

	private enqueue<T>(task: () => Promise<T>): Promise<T> {
		const run = this.queue.then(task);
		this.queue = run.catch(() => {});
		return run;
	}

	private async exchange(mutation?: RpcCall, settled?: (store: LocalStore) => void): Promise<RpcOutcome | undefined> {
		const asked = [...this.active].map(([key, { call }]) => ({ key, call }));
		const response = await this.transport({ ...(mutation ? { mutation } : {}), queries: asked.map(({ call }) => call) });
		let signedOut = false;
		response.queries.forEach((outcome, index) => {
			if ("value" in outcome) this.answers.set(asked[index]!.key, outcome.value);
			else signedOut ||= outcome.error.code === "UNAUTHENTICATED";
		});
		if (settled) this.layers.delete(settled);
		this.publish();
		// Someone subscribed while this was on its way.
		if ([...this.active.keys()].some((key) => !asked.some((one) => one.key === key))) this.refresh();
		if (signedOut) this.onSignedOut();
		return response.mutation;
	}

	private publish(): void {
		const next = new Map(this.answers);
		const store: LocalStore = {
			get: (name, args) => next.get(keyOf(name, args)) as never,
			set: (name, args, value) => void next.set(keyOf(name, args), value),
		};
		for (const layer of this.layers) layer(store);
		const before = this.shown;
		// An answer equal to the last keeps its identity, so nothing re-renders for it.
		for (const [key, value] of next) {
			const old = before.get(key);
			if (old !== undefined && old !== value && JSON.stringify(old) === JSON.stringify(value)) next.set(key, old);
		}
		this.shown = next;
		for (const [key, { listeners }] of this.active) {
			if (before.get(key) !== next.get(key)) for (const listener of [...listeners]) listener();
		}
	}
}
