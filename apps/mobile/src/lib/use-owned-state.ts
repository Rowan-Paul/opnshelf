import { useState } from "react";

/**
 * State that belongs to `owner`, such as which sheet is open for one title of
 * one User. A list reuses its cards for other titles, and a card outlives a
 * sign-out, so plain state would carry an open editor over to the next owner.
 * A late callback from an earlier owner changes nothing.
 */
export function useOwnedState<T>(owner: string, initial: T) {
	const [state, setState] = useState({ owner, value: initial });
	if (state.owner !== owner) setState({ owner, value: initial });
	return [
		state.owner === owner ? state.value : initial,
		(value: T) =>
			setState((current) =>
				current.owner === owner ? { owner, value } : current,
			),
	] as const;
}
