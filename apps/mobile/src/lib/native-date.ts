/** The native date picker takes a `Date`; nothing else in the app does (ADR 0058). */
export const toNativeDate = (milliseconds: number): Date =>
	new Date(milliseconds);
