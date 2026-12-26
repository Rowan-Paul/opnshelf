import { useEffect, useRef, useState } from "react";

export function useNoteDraft({
	open,
	owner,
	saved,
}: {
	open: boolean;
	owner: string;
	saved: string;
}) {
	const [content, setContent] = useState(saved);
	const [base, setBase] = useState(saved);
	const openedFor = useRef<string | null>(null);

	useEffect(() => {
		if (!open) {
			openedFor.current = null;
			return;
		}
		if (openedFor.current === owner && content !== base) return;
		openedFor.current = owner;
		setBase(saved);
		setContent(saved);
	}, [open, owner, saved, content, base]);

	return {
		content,
		setContent,
		newerNote:
			open && saved && saved !== base && content !== base && content !== saved
				? saved
				: null,
		takeNewerNote: () => {
			setBase(saved);
			setContent(saved);
		},
	};
}
