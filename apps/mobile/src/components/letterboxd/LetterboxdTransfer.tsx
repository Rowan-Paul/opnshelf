import {
	getErrorMessage,
	getSessionToken,
	LETTERBOXD_DEFAULT_OPTIONS,
	LETTERBOXD_EXPORT_STEPS,
	LETTERBOXD_PUBLICATION_COPY,
	LETTERBOXD_RECORDS,
	LETTERBOXD_TRANSFER_KEY,
	type LetterboxdTransferDto,
	type LetterboxdTransferIssueDto,
	type LetterboxdTransferOptionsDto,
	letterboxdCanRetry,
	letterboxdPendingCount,
	letterboxdRecordLine,
	letterboxdRecordTotal,
	letterboxdStars,
	letterboxdTransferControllerChooseRating,
	letterboxdTransferControllerConfirm,
	letterboxdTransferControllerDiscard,
	letterboxdTransferControllerIssues,
	letterboxdTransferControllerMatches,
	letterboxdTransferControllerResolve,
	letterboxdTransferControllerRetry,
	letterboxdTransferControllerStatus,
	letterboxdTransferProgress,
	letterboxdWaitingCopy,
} from "@opnshelf/api";
import {
	keepPreviousData,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { File as FsFile } from "expo-file-system";
import { useState } from "react";
import { Pressable, ScrollView, Switch, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import { Button } from "@/components/ui/button";
import { canLoadMore, LoadMoreFooter } from "@/components/ui/load-more";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { env } from "@/lib/env";
import { useEndReached } from "@/lib/use-end-reached";

const card = "gap-3 rounded-2xl border border-border bg-card p-4";
const copy = "text-muted-foreground text-sm leading-5";
const heading = "font-semibold text-foreground text-lg";
const errorCopy = (error: unknown) =>
	getErrorMessage(error, "Could not complete this action. Try again.");
const rowSkeleton = (
	<View className="h-12 animate-pulse rounded-xl bg-background-subtle" />
);

function ErrorText({ error }: { error: unknown }) {
	if (!error) return null;
	return (
		<Text accessibilityRole="alert" className="text-destructive text-sm">
			{errorCopy(error)}
		</Text>
	);
}

export function LetterboxdTransfer() {
	const queryClient = useQueryClient();
	const [options, setOptions] = useState<LetterboxdTransferOptionsDto>(
		LETTERBOXD_DEFAULT_OPTIONS,
	);
	const status = useQuery({
		queryKey: [...LETTERBOXD_TRANSFER_KEY, "status", options.includeDeleted],
		queryFn: async ({ signal }) =>
			(
				await letterboxdTransferControllerStatus({
					query: { includeDeleted: options.includeDeleted },
					signal,
					throwOnError: true,
				})
			).data,
		placeholderData: keepPreviousData,
		refetchInterval: (query) =>
			query.state.data?.status === "matching" ||
			query.state.data?.status === "transferring"
				? 2000
				: false,
	});
	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: LETTERBOXD_TRANSFER_KEY });
	const transfer = status.data;

	return (
		<View className="gap-4">
			<Text className={copy}>
				Bring your Letterboxd history to Opnshelf once, from an account export.
				Later changes on Letterboxd are not followed.
			</Text>
			{status.isPending ? (
				<View className="h-48 animate-pulse rounded-2xl bg-background-subtle" />
			) : status.error && !transfer ? (
				<View className={card}>
					<ErrorText error={status.error} />
					<Button
						label="Try again"
						variant="secondary"
						onPress={() => status.refetch()}
					/>
				</View>
			) : !transfer || transfer.status === "none" ? (
				<View className={card}>
					<Text className={heading}>How it works</Text>
					{LETTERBOXD_EXPORT_STEPS.map((step, index) => (
						<Text key={step} className={copy}>
							{index + 1}. {step}
						</Text>
					))}
					<UploadButton onDone={refresh} />
				</View>
			) : transfer.status === "matching" ||
				transfer.status === "transferring" ? (
				<Progress transfer={transfer} onDone={refresh} />
			) : transfer.status === "ready" ? (
				<Preview
					transfer={transfer}
					options={options}
					setOptions={setOptions}
					onDone={refresh}
				/>
			) : (
				<Result transfer={transfer} onDone={refresh} />
			)}
		</View>
	);
}

function UploadButton({
	onDone,
	replace = false,
}: {
	onDone: () => unknown;
	replace?: boolean;
}) {
	const upload = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "upload"],
		mutationFn: async () => {
			const picked = await FsFile.pickFileAsync({
				mimeTypes: ["application/zip"],
			});
			if (picked.canceled) return;
			// The generated client cannot send multipart from React Native; an
			// expo-file-system File is a Blob that fetch can.
			const form = new FormData();
			form.append("file", picked.result as unknown as Blob);
			const token = getSessionToken();
			const response = await fetch(`${env.apiUrl}/letterboxd-transfer`, {
				method: "POST",
				body: form,
				headers: token ? { Authorization: `Bearer ${token}` } : undefined,
			});
			if (!response.ok) {
				const body = (await response.json().catch(() => null)) as {
					message?: unknown;
				} | null;
				throw new Error(
					typeof body?.message === "string"
						? body.message
						: "Could not read this export. Try again.",
				);
			}
		},
		onSuccess: onDone,
	});
	return (
		<>
			<Button
				label={replace ? "Upload another export" : "Choose export ZIP"}
				variant={replace ? "secondary" : "primary"}
				loading={upload.isPending}
				loadingLabel="Reading your export…"
				onPress={() => upload.mutate()}
			/>
			<ErrorText error={upload.error} />
		</>
	);
}

function useDiscard(onDone: () => unknown) {
	return useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "discard"],
		mutationFn: () =>
			letterboxdTransferControllerDiscard({ throwOnError: true }),
		onSuccess: onDone,
	});
}

function Progress({
	transfer,
	onDone,
}: {
	transfer: LetterboxdTransferDto;
	onDone: () => unknown;
}) {
	const { done, total } = letterboxdTransferProgress(transfer);
	const matching = transfer.status === "matching";
	const discard = useDiscard(onDone);
	const waiting = letterboxdWaitingCopy(transfer);
	return (
		<View className={card} accessibilityLiveRegion="polite">
			<Text className={heading}>
				{matching ? "Matching your films" : "Transferring your records"}
			</Text>
			<Text className={copy}>
				{done.toLocaleString("en")} of {total.toLocaleString("en")}{" "}
				{matching ? "films looked up" : "records written"}
			</Text>
			<View
				accessibilityRole="progressbar"
				accessibilityValue={{ min: 0, max: Math.max(total, 1), now: done }}
				className="h-2 overflow-hidden rounded-full bg-background-subtle"
			>
				<View
					className="h-2 rounded-full bg-primary"
					style={{ width: `${total ? (done / total) * 100 : 0}%` }}
				/>
			</View>
			{waiting ? <Text className={copy}>{waiting}</Text> : null}
			{matching ? (
				<Button
					label="Cancel"
					variant="secondary"
					loading={discard.isPending}
					onPress={() => discard.mutate()}
				/>
			) : (
				<>
					<Text className={copy}>
						You can leave this screen. The transfer continues on its own and its
						result stays here.
					</Text>
					<RecordList transfer={transfer} finished />
				</>
			)}
		</View>
	);
}

function RecordList({
	transfer,
	finished,
	options,
	onChange,
}: {
	transfer: LetterboxdTransferDto;
	finished: boolean;
	options?: LetterboxdTransferOptionsDto;
	onChange?: (options: LetterboxdTransferOptionsDto) => void;
}) {
	return (
		<View>
			{LETTERBOXD_RECORDS.map(({ value, label, detail }) => {
				const records = transfer.records.find((r) => r.type === value);
				const selected = (options ?? transfer.options)?.[value] ?? true;
				if (!records) return null;
				if (finished && (!selected || !letterboxdRecordTotal(records)))
					return null;
				const empty =
					!finished && !letterboxdRecordTotal(records) && !records.excluded;
				return (
					<View
						key={value}
						className="flex-row items-start gap-3 border-border border-t py-3"
					>
						<View className="flex-1 gap-0.5">
							<Text className="font-medium text-foreground">{label}</Text>
							<Text className={copy}>
								{empty
									? "None in this export"
									: selected || finished
										? letterboxdRecordLine(records, finished)
										: "Not transferred"}
							</Text>
							{!finished && !empty ? (
								<Text className={copy}>{detail}</Text>
							) : null}
						</View>
						{options && onChange && !empty ? (
							<Switch
								accessibilityLabel={`Transfer ${label}`}
								value={options[value]}
								onValueChange={(checked) =>
									onChange({ ...options, [value]: checked })
								}
							/>
						) : null}
					</View>
				);
			})}
		</View>
	);
}

function Toggle({
	label,
	detail,
	value,
	onChange,
}: {
	label: string;
	detail: string;
	value: boolean;
	onChange: (value: boolean) => void;
}) {
	return (
		<View className="flex-row items-start gap-3 border-border border-t py-3">
			<View className="flex-1 gap-0.5">
				<Text className="font-medium text-foreground">{label}</Text>
				<Text className={copy}>{detail}</Text>
			</View>
			<Switch
				accessibilityLabel={label}
				value={value}
				onValueChange={onChange}
			/>
		</View>
	);
}

function Preview({
	transfer,
	options,
	setOptions,
	onDone,
}: {
	transfer: LetterboxdTransferDto;
	options: LetterboxdTransferOptionsDto;
	setOptions: (options: LetterboxdTransferOptionsDto) => void;
	onDone: () => unknown;
}) {
	const pending = letterboxdPendingCount(transfer, options);
	const confirm = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "confirm"],
		mutationFn: () =>
			letterboxdTransferControllerConfirm({
				body: options,
				throwOnError: true,
			}),
		onSuccess: onDone,
	});
	const discard = useDiscard(onDone);
	const [showFiles, setShowFiles] = useState(false);
	const reviews = transfer.records.find((r) => r.type === "reviews");
	const unsupported = transfer.files.filter(
		(file) => !file.supported || file.note,
	);
	return (
		<>
			<View className={card}>
				<Text className={heading}>What will transfer</Text>
				<Text className={copy}>
					Nothing has been written yet. Existing Opnshelf records are never
					changed or removed, except a Rating you choose to replace below.
				</Text>
				<View>
					<RecordList
						transfer={transfer}
						finished={false}
						options={options}
						onChange={setOptions}
					/>
					{transfer.deleted > 0 ? (
						<Toggle
							label={`Include ${transfer.deleted.toLocaleString("en")} deleted ${transfer.deleted === 1 ? "entry" : "entries"}`}
							detail="Diary entries and Reviews you deleted on Letterboxd are still in the export. They are left out unless you turn this on."
							value={options.includeDeleted}
							onChange={(includeDeleted) =>
								setOptions({ ...options, includeDeleted })
							}
						/>
					) : null}
					{options.reviews && (reviews?.pending ?? 0) > 0 ? (
						<Toggle
							label="Mark transferred Reviews as containing spoilers"
							detail="The export does not say which Reviews you marked for spoilers on Letterboxd, so this applies to all of them."
							value={options.reviewSpoilers}
							onChange={(reviewSpoilers) =>
								setOptions({ ...options, reviewSpoilers })
							}
						/>
					) : null}
				</View>
			</View>
			{transfer.unresolvedTitles > 0 ? (
				<Issues
					view="unresolved"
					title="Films without a match"
					description="The export names films by title and year only. These could not be matched with certainty and are left out until you choose the right film."
					editable
					onDone={onDone}
				/>
			) : null}
			{options.ratings ? (
				<Issues
					view="conflicts"
					title="Ratings that differ"
					description="You rated these on both services. Your Opnshelf Rating is kept unless you choose the Letterboxd one."
					editable
					onDone={onDone}
				/>
			) : null}
			{unsupported.length > 0 ? (
				<View className={card}>
					<Pressable
						accessibilityRole="button"
						accessibilityState={{ expanded: showFiles }}
						onPress={() => setShowFiles(!showFiles)}
						className="min-h-11 justify-center"
					>
						<Text className="font-semibold text-foreground">
							What is not transferred {showFiles ? "−" : "+"}
						</Text>
					</Pressable>
					{showFiles ? (
						<>
							<Text className={copy}>
								Tags, the rewatch marker and the Rating on a single diary entry
								have no Opnshelf equivalent. Each film gets your current Rating.
							</Text>
							{unsupported.map((file) => (
								<Text key={file.name} className={copy}>
									<Text className="font-medium text-foreground text-sm">
										{file.name}
									</Text>{" "}
									· {file.note}
								</Text>
							))}
						</>
					) : null}
				</View>
			) : null}
			<View className={card}>
				<Text className={heading}>Confirm</Text>
				<Text className={copy}>{LETTERBOXD_PUBLICATION_COPY}</Text>
				<ErrorText error={confirm.error} />
				<Button
					label={
						pending
							? `Transfer ${pending.toLocaleString("en")} ${pending === 1 ? "record" : "records"}`
							: "Nothing to transfer"
					}
					disabled={!pending}
					loading={confirm.isPending}
					onPress={() => confirm.mutate()}
				/>
				<Button
					label="Discard"
					variant="secondary"
					loading={discard.isPending}
					onPress={() => discard.mutate()}
				/>
			</View>
		</>
	);
}

function Result({
	transfer,
	onDone,
}: {
	transfer: LetterboxdTransferDto;
	onDone: () => unknown;
}) {
	const retry = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "retry"],
		mutationFn: () => letterboxdTransferControllerRetry({ throwOnError: true }),
		onSuccess: onDone,
	});
	const discard = useDiscard(onDone);
	const failed = transfer.records.some((records) => records.failed > 0);
	return (
		<>
			<View className={card}>
				<Text className={heading}>Transfer finished</Text>
				{transfer.completedAt ? (
					<Text className={copy}>
						{new Date(transfer.completedAt).toLocaleString([], {
							dateStyle: "medium",
							timeStyle: "short",
						})}
					</Text>
				) : null}
				<RecordList transfer={transfer} finished />
				<ErrorText error={retry.error} />
				{letterboxdCanRetry(transfer) ? (
					<Button
						label={failed ? "Retry what is left" : "Transfer matched films"}
						loading={retry.isPending}
						onPress={() => retry.mutate()}
					/>
				) : null}
				<UploadButton onDone={onDone} replace />
				<Button
					label="Clear result"
					variant="secondary"
					loading={discard.isPending}
					onPress={() => discard.mutate()}
				/>
			</View>
			{failed ? (
				<Issues
					view="failed"
					title="Could not be transferred"
					description="Nothing was changed for these. Retry runs them again."
					onDone={onDone}
				/>
			) : null}
			{transfer.unresolvedTitles > 0 ? (
				<Issues
					view="unresolved"
					title="Films without a match"
					description="Choose the right film, then transfer what was left out."
					editable
					onDone={onDone}
				/>
			) : null}
		</>
	);
}

function Issues({
	view,
	title,
	description,
	editable = false,
	onDone,
}: {
	view: "unresolved" | "conflicts" | "failed";
	title: string;
	description: string;
	editable?: boolean;
	onDone: () => unknown;
}) {
	const [matching, setMatching] = useState<LetterboxdTransferIssueDto | null>(
		null,
	);
	const issues = useInfiniteQuery({
		queryKey: [...LETTERBOXD_TRANSFER_KEY, "issues", view],
		queryFn: async ({ pageParam, signal }) =>
			(
				await letterboxdTransferControllerIssues({
					query: { view, page: pageParam, pageSize: 20 },
					signal,
					throwOnError: true,
				})
			).data,
		initialPageParam: 1,
		getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
	});
	useEndReached(() => {
		if (canLoadMore(issues)) void issues.fetchNextPage();
	});
	const choose = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "rating"],
		mutationFn: (body: {
			choice: "opnshelf" | "letterboxd";
			itemId?: string;
		}) =>
			letterboxdTransferControllerChooseRating({ body, throwOnError: true }),
		onSuccess: onDone,
	});
	const total = issues.data?.pages[0]?.total;
	if (total === 0) return null;
	const items = issues.data?.pages.flatMap((page) => page.items) ?? [];
	return (
		<View className={card}>
			<Text className={heading}>
				{title}
				{total ? ` (${total.toLocaleString("en")})` : ""}
			</Text>
			<Text className={copy}>{description}</Text>
			{view === "conflicts" && editable ? (
				<View className="flex-row gap-2">
					<Button
						label="Use Letterboxd for all"
						variant="secondary"
						size="sm"
						className="flex-1"
						disabled={choose.isPending}
						onPress={() => choose.mutate({ choice: "letterboxd" })}
					/>
					<Button
						label="Keep Opnshelf for all"
						variant="secondary"
						size="sm"
						className="flex-1"
						disabled={choose.isPending}
						onPress={() => choose.mutate({ choice: "opnshelf" })}
					/>
				</View>
			) : null}
			{issues.error && !issues.data ? <ErrorText error={issues.error} /> : null}
			{issues.isPending ? rowSkeleton : null}
			<View>
				{items.map((item) => (
					<View key={item.id} className="gap-2 border-border border-t py-3">
						<Text className="font-medium text-foreground">
							{item.name}
							{item.year ? ` (${item.year})` : ""}
						</Text>
						{view === "failed" ? (
							<Text className={copy}>
								{LETTERBOXD_RECORDS.find((r) => r.value === item.type)?.label}
								{item.reason ? ` · ${item.reason}` : ""}
							</Text>
						) : null}
						{view === "conflicts" ? (
							<Text className={copy}>
								Opnshelf {letterboxdStars(item.opnshelfRating ?? 0)} ·
								Letterboxd {letterboxdStars(item.letterboxdRating ?? 0)}
							</Text>
						) : null}
						{view === "unresolved" && editable ? (
							<Button
								label="Choose film"
								variant="secondary"
								size="sm"
								className="self-start"
								accessibilityLabel={`Choose film for ${item.name}`}
								onPress={() => setMatching(item)}
							/>
						) : null}
						{view === "conflicts" && editable ? (
							<View className="flex-row gap-2">
								{(["opnshelf", "letterboxd"] as const).map((choice) => (
									<Button
										key={choice}
										label={
											choice === "opnshelf" ? "Keep Opnshelf" : "Use Letterboxd"
										}
										variant={item.choice === choice ? "primary" : "secondary"}
										size="sm"
										className="flex-1"
										accessibilityState={{ selected: item.choice === choice }}
										disabled={choose.isPending}
										onPress={() => choose.mutate({ choice, itemId: item.id })}
									/>
								))}
							</View>
						) : null}
					</View>
				))}
			</View>
			<LoadMoreFooter
				isFetchingNextPage={issues.isFetchingNextPage}
				isFetchNextPageError={issues.isFetchNextPageError}
				onRetry={() => void issues.fetchNextPage()}
				skeleton={rowSkeleton}
			/>
			{matching ? (
				<MatchSheet
					title={matching}
					onClose={() => setMatching(null)}
					onDone={onDone}
				/>
			) : null}
		</View>
	);
}

function MatchSheet({
	title,
	onClose,
	onDone,
}: {
	title: LetterboxdTransferIssueDto;
	onClose: () => void;
	onDone: () => unknown;
}) {
	const insets = useSafeAreaInsets();
	const [search, setSearch] = useState(title.name);
	const [query, setQuery] = useState(title.name);
	const matches = useQuery({
		queryKey: [...LETTERBOXD_TRANSFER_KEY, "matches", title.id, query],
		queryFn: async ({ signal }) =>
			(
				await letterboxdTransferControllerMatches({
					path: { titleId: title.id },
					query: { query },
					signal,
					throwOnError: true,
				})
			).data,
		placeholderData: keepPreviousData,
	});
	const resolve = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "resolve"],
		mutationFn: (movieId: string) =>
			letterboxdTransferControllerResolve({
				path: { titleId: title.id },
				body: { movieId },
				throwOnError: true,
			}),
		onSuccess: async () => {
			await onDone();
			onClose();
		},
	});
	const submit = () => setQuery(search.trim() || title.name);
	return (
		<BottomSheetModal visible onRequestClose={onClose}>
			<View className="flex-1 justify-end">
				<Pressable
					accessibilityLabel="Close film search"
					className="flex-1"
					onPress={onClose}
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
						<Text className={heading}>
							{title.name}
							{title.year ? ` (${title.year})` : ""}
						</Text>
						<Text className={copy}>
							Choose the film this Letterboxd entry is about.
						</Text>
						<TextField
							label="Search films"
							variant="subtle"
							value={search}
							onChangeText={setSearch}
							onSubmitEditing={submit}
							returnKeyType="search"
							autoCorrect={false}
						/>
						<Button label="Search" variant="secondary" onPress={submit} />
						<ErrorText error={matches.error ?? resolve.error} />
						{matches.isPending ? rowSkeleton : null}
						{matches.data?.length === 0 ? (
							<Text className={copy}>No films found. Try another title.</Text>
						) : null}
						<View
							className={`gap-2 ${matches.isPlaceholderData ? "opacity-60" : ""}`}
						>
							{matches.data?.map((match) => (
								<Pressable
									key={match.tmdbId}
									accessibilityRole="button"
									disabled={resolve.isPending}
									onPress={() => resolve.mutate(match.tmdbId)}
									className="gap-1 rounded-xl border border-border p-3 active:bg-background-subtle"
								>
									<Text className="font-medium text-foreground">
										{match.title}
										{match.year ? ` (${match.year})` : ""}
									</Text>
									{match.overview ? (
										<Text className={copy} numberOfLines={2}>
											{match.overview}
										</Text>
									) : null}
								</Pressable>
							))}
						</View>
					</ScrollView>
				</View>
			</View>
		</BottomSheetModal>
	);
}
