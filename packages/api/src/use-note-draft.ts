import { useState } from "react";

export function useNoteDraft({
	open,
	owner,
	saved,
	writing,
}: {
	open: boolean;
	owner: string;
	saved: string;
	writing: boolean;
}) {
	const [draft, setDraft] = useState({
		openedFor: open ? owner : null,
		base: saved,
		content: saved,
		edited: false,
	});
	const fresh = {
		openedFor: owner,
		base: saved,
		content: saved,
		edited: false,
	};

	let current = draft;
	if (!open) {
		if (draft.openedFor !== null) current = { ...draft, openedFor: null };
	} else if (
		draft.openedFor !== owner ||
		(!draft.edited && draft.base !== saved)
	) {
		current = fresh;
	}
	if (current !== draft) setDraft(current);

	const { base, content, edited } = current;
	const conflict =
		open && !writing && edited && saved !== base && content.trim() !== saved;

	return {
		content,
		setContent: (next: string) =>
			setDraft((previous) => ({ ...previous, content: next, edited: true })),
		newerNote: conflict && saved ? saved : null,
		noteWasDeleted: conflict && !saved,
		takeNewerNote: () => setDraft(fresh),
	};
}
