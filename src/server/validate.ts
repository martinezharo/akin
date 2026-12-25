/** Just enough validation for what the app's own client sends. */
import { AppError } from "./errors";

type Check<T> = (value: unknown) => value is T;
type Shape = Record<string, Check<unknown>>;
type Checked<S extends Shape> = { [K in keyof S as undefined extends Of<S[K]> ? never : K]: Of<S[K]> } & {
	[K in keyof S as undefined extends Of<S[K]> ? K : never]?: Of<S[K]>;
};
type Of<C> = C extends Check<infer T> ? T : never;

const MAX_STRING = 1_000;

export const string: Check<string> = (value): value is string => typeof value === "string" && value.length <= MAX_STRING;
export const number: Check<number> = (value): value is number => typeof value === "number" && Number.isFinite(value);
export const boolean: Check<boolean> = (value): value is boolean => typeof value === "boolean";

export const optional = <T>(check: Check<T>): Check<T | undefined> =>
	(value): value is T | undefined => value === undefined || check(value);

export const array = <T>(check: Check<T>): Check<T[]> => (value): value is T[] => Array.isArray(value) && value.every(check);

export const object = <S extends Shape>(shape: S): Check<Checked<S>> =>
	(value): value is Checked<S> =>
		typeof value === "object" && value !== null && !Array.isArray(value) &&
		Object.entries(shape).every(([key, check]) => check((value as Record<string, unknown>)[key]));

export function parse<T>(check: Check<T>, value: unknown): T {
	if (!check(value)) throw new AppError("INVALID_ARGUMENTS", "Invalid arguments");
	return value;
}
