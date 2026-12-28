import {
	type AtmochiDto,
	usersControllerGetProfileAtmochiOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { PawPrint } from "lucide-react";
import { posthog } from "#/integrations/posthog/provider";

const FRAME = 24;

/** The pet facing forward and standing still: row 0, column 1 of its sheet. */
export function AtmochiSprite({
	spriteSheet,
	scale,
}: {
	spriteSheet: AtmochiDto["spriteSheet"];
	/** Whole numbers only, or the pixels smear. */
	scale: 1 | 2;
}) {
	const size = FRAME * scale;
	return (
		<span
			aria-hidden="true"
			className="flex shrink-0 items-center justify-center overflow-hidden"
			style={{ width: size, height: size }}
		>
			{spriteSheet ? (
				// Centred, so the middle of the three columns shows.
				<img
					src={spriteSheet}
					alt=""
					className="max-w-none shrink-0 self-start"
					style={{
						width: size * 3,
						height: size * 4,
						imageRendering: "pixelated",
					}}
				/>
			) : (
				<PawPrint className="size-1/2 text-(--foreground-muted)" />
			)}
		</span>
	);
}

/** The Atmochi a user chose to show. Nothing when it can't be loaded. */
export function ProfileAtmochi({ handle }: { handle: string }) {
	const { data, isPending } = useQuery(
		usersControllerGetProfileAtmochiOptions({ path: { handle } }),
	);
	if (isPending) {
		return (
			<div className="mt-2 flex items-center gap-2" aria-hidden="true">
				<div className="size-12 animate-pulse rounded bg-(--background-subtle)" />
				<div className="h-3.5 w-20 animate-pulse rounded bg-(--background-subtle)" />
			</div>
		);
	}
	const pet = data?.atmochi;
	if (!pet) return null;
	return (
		<a
			href={pet.url}
			onClick={() => posthog.capture("atmochi_opened")}
			target="_blank"
			rel="noopener noreferrer"
			className="group mt-2 flex w-fit max-w-full items-center gap-2 rounded-md"
		>
			<AtmochiSprite spriteSheet={pet.spriteSheet} scale={2} />
			<span className="min-w-0">
				<span className="block truncate font-medium text-sm group-hover:underline">
					{pet.name}
				</span>
				<span className="block text-(--foreground-muted) text-xs">Atmochi</span>
			</span>
		</a>
	);
}
