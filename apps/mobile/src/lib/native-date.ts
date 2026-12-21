/** The native date picker takes a `Date`; nothing else in the app does (ADR 0057). */
export const toNativeDate = (milliseconds: number): Date =>
	new Date(milliseconds);
