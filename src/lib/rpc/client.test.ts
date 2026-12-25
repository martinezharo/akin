import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RpcRequest, RpcResponse } from "@/server/rpc";
import { type LocalStore, RpcClient } from "./client";

const HAIR = { name: "pet.get", args: {} };
const KEY = "pet.get {}";
const pet = (hairId: string) => ({ skinId: "ember", hairId, ownedSkinIds: [], balance: 0, xp: 0 });
const paint = (store: LocalStore, { hairId }: { hairId: string }) => store.set("pet.get", {}, pet(hairId) as never);

/** A server that answers when told to. */
function server() {
	const calls: { request: RpcRequest; answer: (response: RpcResponse) => Promise<void>; fail: () => Promise<void> }[] = [];
	const settle = () => vi.advanceTimersByTimeAsync(0);
	const transport = (request: RpcRequest) =>
		new Promise<RpcResponse>((resolve, reject) =>
			calls.push({
				request,
				answer: async (response) => { resolve(response); await settle(); },
				fail: async () => { reject(new Error("offline")); await settle(); },
			}));
	return { calls, transport, settle };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("RpcClient", () => {
	it("shows a change at once, and sends it with what is on screen", async () => {
		const { calls, transport, settle } = server();
		const client = new RpcClient(transport);
		client.subscribe(HAIR, () => {});
		await settle();
		await calls[0]!.answer({ queries: [{ value: pet("honey") }] });

		const done = client.mutate("pet.setHair", { hairId: "mint" }, paint);
		expect(client.read(KEY)).toMatchObject({ hairId: "mint" });
		await settle();
		expect(calls[1]!.request).toEqual({ mutation: { name: "pet.setHair", args: { hairId: "mint" } }, queries: [HAIR] });
		await calls[1]!.answer({ mutation: { value: null }, queries: [{ value: pet("mint") }] });
		await done;
		expect(client.read(KEY)).toMatchObject({ hairId: "mint" });
		expect(calls).toHaveLength(2);
	});

	it("takes a refused change back and says why", async () => {
		const { calls, transport, settle } = server();
		const client = new RpcClient(transport);
		client.subscribe(HAIR, () => {});
		await settle();
		await calls[0]!.answer({ queries: [{ value: pet("honey") }] });
		const refused = expect(client.mutate("pet.setHair", { hairId: "mint" }, paint)).rejects.toThrow("Not today");
		await settle();
		await calls[1]!.answer({ mutation: { error: { code: "NO", message: "Not today" } }, queries: [{ value: pet("honey") }] });
		await refused;
		expect(client.read(KEY)).toMatchObject({ hairId: "honey" });
	});

	it("sends changes in order, and keeps later ones on screen meanwhile", async () => {
		const { calls, transport, settle } = server();
		const client = new RpcClient(transport);
		client.subscribe(HAIR, () => {});
		await settle();
		await calls[0]!.answer({ queries: [{ value: pet("honey") }] });
		void client.mutate("pet.setHair", { hairId: "mint" }, paint);
		void client.mutate("pet.setHair", { hairId: "rose" }, paint);
		await settle();
		expect(calls).toHaveLength(2);
		await calls[1]!.answer({ mutation: { value: null }, queries: [{ value: pet("mint") }] });
		expect(client.read(KEY)).toMatchObject({ hairId: "rose" });
		expect(calls[2]!.request.mutation?.args).toEqual({ hairId: "rose" });
	});

	it("asks again after a failure, and only tells listeners about real changes", async () => {
		const { calls, transport, settle } = server();
		const client = new RpcClient(transport);
		const listener = vi.fn();
		client.subscribe(HAIR, listener);
		await settle();
		await calls[0]!.fail();
		await vi.advanceTimersByTimeAsync(1_000);
		await calls[1]!.answer({ queries: [{ value: pet("honey") }] });
		expect(listener).toHaveBeenCalledTimes(1);
		client.refresh();
		client.refresh();
		await settle();
		expect(calls).toHaveLength(3);
		await calls[2]!.answer({ queries: [{ value: pet("honey") }] });
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it("notices a session that ended", async () => {
		const { calls, transport, settle } = server();
		const signedOut = vi.fn();
		const client = new RpcClient(transport, signedOut);
		client.subscribe(HAIR, () => {});
		await settle();
		await calls[0]!.answer({ queries: [{ error: { code: "UNAUTHENTICATED", message: "Sign in" } }] });
		expect(signedOut).toHaveBeenCalledOnce();
		expect(client.read(KEY)).toBeUndefined();
	});
});
