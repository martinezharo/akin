/** An error whose message is meant for the person using the app; any other becomes a generic one. */
export class AppError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

export const unauthenticated = () => new AppError("UNAUTHENTICATED", "Sign in to continue");
