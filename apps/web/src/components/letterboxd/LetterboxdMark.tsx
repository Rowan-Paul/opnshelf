/**
 * Letterboxd's own dots decal from letterboxd.com/about/brand, shown
 * unaltered, to say where a transfer comes from.
 */
export function LetterboxdMark({ className }: { className?: string }) {
	return (
		<img
			src="/integrations/letterboxd.png"
			alt=""
			aria-hidden="true"
			className={className}
		/>
	);
}
