"use client";

import { useCallback, useSyncExternalStore } from "react";
import { authClient } from "@/lib/auth-client";
import type { RpcResponse } from "@/server/rpc";
import {
	type MutationArgs,
	type MutationName,
	type MutationResult,
	type Optimistic,
	type QueryArgs,
	type QueryName,
	type QueryResult,
	RpcClient,
} from "./client";

const TIMEOUT_MS = 15_000;

const client = new RpcClient(
	async (request) => {
		const response = await fetch("/api/rpc", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(request),
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`The server answered ${response.status}`);
		return (await response.json()) as RpcResponse;
	},
	() => authClient.$store.notify("$sessionSignal"),
);

// Another device, or a friend, may have changed things while this one was away.
if (typeof window !== "undefined") {
	window.addEventListener("online", () => client.refresh());
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") client.refresh();
	});
}

/** The query's latest answer, kept up to date; `undefined` until the first one, or while skipped. */
export function useQuery<N extends QueryName>(name: N, args: QueryArgs<N> | "skip"): QueryResult<N> | undefined {
	const serialized = args === "skip" ? null : JSON.stringify(args);
	const subscribe = useCallback(
		(listener: () => void) =>
			serialized === null ? () => {} : client.subscribe({ name, args: JSON.parse(serialized) }, listener),
		[name, serialized],
	);
	const read = () => (serialized === null ? undefined : client.read(`${name} ${serialized}`));
	return useSyncExternalStore(subscribe, read, () => undefined) as QueryResult<N> | undefined;
}

export function useMutation<N extends MutationName>(name: N, optimistic?: Optimistic<N>) {
	return useCallback(
		(args: MutationArgs<N>): Promise<MutationResult<N>> => client.mutate(name, args, optimistic),
		[name, optimistic],
	);
}

export type { LocalStore, QueryResult } from "./client";
