import type { IntegrationMatchCandidateDto } from "@opnshelf/api";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PosterImage } from "@/components/media/PosterImage";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { posterUrl } from "@/lib/tmdb";

const copy = "text-muted-foreground text-sm";

/**
 * Lets the User pick the TMDB title a record from another service is about.
 * It searches on the record's own title straight away, and shows posters
 * because several titles often share one name and year.
 */
export function MatchPicker({
	title,
	description,
	initialSearch,
	queryKey,
	search: fetchMatches,
	onPick,
	onClose,
	pending = false,
	pickAfterClose = false,
	pickError,
	errorCopy,
}: {
	title: string;
	description: string;
	initialSearch: string;
	queryKey: readonly unknown[];
	search: (
		query: string,
		signal: AbortSignal,
	) => Promise<IntegrationMatchCandidateDto[]>;
	onPick: (match: IntegrationMatchCandidateDto) => void;
	onClose: () => void;
	pending?: boolean;
	/**
	 * Hand the pick over once this sheet has gone, for a caller that opens
	 * another sheet with it: one presented on top is dismissed with this one.
	 */
	pickAfterClose?: boolean;
	pickError?: unknown;
	errorCopy: (error: unknown) => string;
}) {
	const insets = useSafeAreaInsets();
	const [open, setOpen] = useState(true);
	const picked = useRef<IntegrationMatchCandidateDto | null>(null);
	const close = () => setOpen(false);
	const [search, setSearch] = useState(initialSearch);
	const [query, setQuery] = useState(initialSearch);
	const matches = useQuery({
		queryKey: [...queryKey, query],
		queryFn: ({ signal }) => fetchMatches(query, signal),
		placeholderData: keepPreviousData,
	});
	const failure = matches.error ?? pickError;
	const submit = () => setQuery(search.trim() || initialSearch);
	return (
		<BottomSheetModal
			visible={open}
			onRequestClose={close}
			onClosed={() => (picked.current ? onPick(picked.current) : onClose())}
		>
			<View className="flex-1 justify-end">
				<Pressable
					accessibilityLabel="Close title search"
					className="flex-1"
					onPress={close}
				/>
				<View
					accessibilityViewIsModal
					className="max-h-[85%] rounded-t-2xl border border-border bg-card"
					style={{ paddingBottom: Math.max(insets.bottom, 16) }}
				>
					<ScrollView
						contentContainerStyle={{ padding: 20, gap: 12 }}
						keyboardShouldPersistTaps="handled"
					>
						<Text className="font-semibold text-foreground text-lg">
							{title}
						</Text>
						<Text className={copy}>{description}</Text>
						<TextField
							label="Search titles"
							accessibilityLabel="Search titles"
							variant="subtle"
							value={search}
							onChangeText={setSearch}
							onSubmitEditing={submit}
							returnKeyType="search"
							autoCorrect={false}
						/>
						<Button label="Search" variant="secondary" onPress={submit} />
						{failure ? (
							<Text
								accessibilityRole="alert"
								className="text-destructive text-sm"
							>
								{errorCopy(failure)}
							</Text>
						) : null}
						{matches.isPending ? (
							<View className="h-12 animate-pulse rounded-xl bg-background-subtle" />
						) : null}
						{matches.data?.length === 0 ? (
							<Text className={copy}>Nothing found. Try another title.</Text>
						) : null}
						<View
							className={`gap-2 ${matches.isPlaceholderData ? "opacity-60" : ""}`}
						>
							{matches.data?.map((match) => (
								<Pressable
									key={`${match.mediaType}:${match.tmdbId}`}
									accessibilityRole="button"
									disabled={pending}
									onPress={() => {
										if (!pickAfterClose) return onPick(match);
										picked.current = match;
										close();
									}}
									className="flex-row gap-3 rounded-xl border border-border p-3 active:bg-background-subtle"
								>
									<View className="h-24 w-16 overflow-hidden rounded-lg bg-background-subtle">
										{match.posterPath ? (
											<PosterImage
												url={posterUrl(match.posterPath, "w185")}
												className="h-24 w-16"
											/>
										) : null}
									</View>
									<View className="min-w-0 flex-1 gap-1">
										<Text className="font-medium text-foreground">
											{match.title}
											{match.year ? ` (${match.year})` : ""}
										</Text>
										{match.overview ? (
											<Text className={copy} numberOfLines={3}>
												{match.overview}
											</Text>
										) : null}
									</View>
								</Pressable>
							))}
						</View>
					</ScrollView>
				</View>
			</View>
		</BottomSheetModal>
	);
}
