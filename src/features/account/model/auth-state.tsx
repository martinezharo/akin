"use client";

import type { ReactNode } from "react";
import { authClient } from "@/lib/auth-client";

/**
 * Whether someone is signed in. A session that could not be asked for is still
 * loading, not signed out: it must not turn an account offline into a guest.
 */
export function useAuthState(): { isLoading: boolean; isAuthenticated: boolean } {
	const { data, isPending, error } = authClient.useSession();
	return { isAuthenticated: data !== null, isLoading: data === null && (isPending || error !== null) };
}

export function Authenticated({ children }: { children: ReactNode }) {
	return useAuthState().isAuthenticated ? children : null;
}

export function Unauthenticated({ children }: { children: ReactNode }) {
	const { isAuthenticated, isLoading } = useAuthState();
	return isAuthenticated || isLoading ? null : children;
}

export function AuthLoading({ children }: { children: ReactNode }) {
	return useAuthState().isLoading ? children : null;
}
