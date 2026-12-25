import {
	getErrorMessage,
	type NotificationSettingsDto,
	notificationsControllerConfirmEmailMutation,
	notificationsControllerRequestEmailMutation,
	notificationsControllerSettingsOptions,
	notificationsControllerUpdateSettingsMutation,
	type OnboardingNotificationTopic,
	ONBOARDING_NOTIFICATION_TOPICS as TOPICS,
	type UpdateNotificationSettingsDto,
} from "@opnshelf/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	Bookmark,
	CalendarDays,
	ChartNoAxesColumn,
	type LucideIcon,
	Tv,
} from "lucide-react";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { Switch } from "#/components/ui/switch";
import { cn } from "#/lib/utils";

const ICONS: Record<OnboardingNotificationTopic["email"], LucideIcon> = {
	emailWatchlistReleases: Bookmark,
	emailNewSeasons: Tv,
	emailNewReleases: CalendarDays,
	emailStats: ChartNoAxesColumn,
};

const FIELD =
	"w-full rounded-lg border border-(--border) bg-(--background) px-3 py-2";

/** Onboarding drafts are separate from Settings' immediate-save controls. */
export function NotificationsStep({ onNext }: { onNext: () => void }) {
	const query = useQuery(notificationsControllerSettingsOptions());
	if (query.data)
		return <NotificationsDraft settings={query.data} onNext={onNext} />;
	return (
		<div className="card space-y-6 p-5 sm:p-7">
			{query.isError ? (
				<button
					type="button"
					className="btn btn-secondary"
					onClick={() => void query.refetch()}
				>
					Could not load settings. Retry
				</button>
			) : (
				<div className="space-y-2.5" aria-hidden="true">
					<div className="mb-6 h-14 animate-pulse rounded bg-(--background-subtle)" />
					{TOPICS.map((topic) => (
						<div
							key={topic.email}
							className="h-[4.5rem] animate-pulse rounded-xl bg-(--background-subtle)"
						/>
					))}
				</div>
			)}
			<button type="button" className="btn btn-ghost w-full" onClick={onNext}>
				Not now
			</button>
		</div>
	);
}

function TopicCard({
	topic,
	checked,
	disabled,
	onChange,
}: {
	topic: OnboardingNotificationTopic;
	checked: boolean;
	disabled: boolean;
	onChange: (checked: boolean) => void;
}) {
	const Icon = ICONS[topic.email];
	const id = `onboarding-${topic.email}`;
	return (
		<label
			htmlFor={id}
			className="flex cursor-pointer items-center gap-3.5 rounded-xl border border-(--border) px-4 py-3"
		>
			<span
				className={cn(
					"flex size-10 shrink-0 items-center justify-center rounded-lg bg-(--background-subtle)",
					!checked && "opacity-50",
				)}
			>
				<Icon className="size-5 text-(--accent-text)" aria-hidden="true" />
			</span>
			<span className="min-w-0 flex-1">
				<span id={`${id}-label`} className="block font-semibold">
					{topic.label}
				</span>
				<span
					id={`${id}-example`}
					className="block text-(--foreground-muted) text-sm"
				>
					“{topic.example}”
				</span>
			</span>
			<Switch
				id={id}
				aria-labelledby={`${id}-label`}
				aria-describedby={`${id}-example`}
				checked={checked}
				onCheckedChange={onChange}
				disabled={disabled}
			/>
		</label>
	);
}

function NotificationsDraft({
	settings,
	onNext,
}: {
	settings: NotificationSettingsDto;
	onNext: () => void;
}) {
	const queryClient = useQueryClient();
	const [stage, setStage] = useState<"topics" | "address" | "confirmation">(
		"topics",
	);
	const [topics, setTopics] = useState(() =>
		TOPICS.map((topic) => !settings.emailVerified || settings[topic.email]),
	);
	const [address, setAddress] = useState(settings.email ?? "");
	const [confirmedAddress, setConfirmedAddress] = useState(
		settings.emailVerified ? settings.email?.toLowerCase() : undefined,
	);
	const [sentAddress, setSentAddress] = useState("");
	const [code, setCode] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inFlight = useRef(false);
	const requestEmail = useMutation({
		mutationKey: ["notifications", "email", "request"],
		...notificationsControllerRequestEmailMutation(),
	});
	const confirmEmail = useMutation({
		mutationKey: ["notifications", "email", "confirm"],
		...notificationsControllerConfirmEmailMutation(),
	});
	const update = useMutation({
		mutationKey: ["notifications", "settings", "update"],
		...notificationsControllerUpdateSettingsMutation(),
	});
	const normalizedAddress = address.trim().toLowerCase();
	const addressConfirmed =
		!!normalizedAddress && normalizedAddress === confirmedAddress;
	const hasTopics = topics.some(Boolean);

	const run = async (action: () => Promise<void>) => {
		if (inFlight.current) return;
		inFlight.current = true;
		setPending(true);
		setError(null);
		try {
			await action();
		} catch (reason) {
			setError(
				getErrorMessage(reason, "Could not set up notifications. Try again."),
			);
		} finally {
			inFlight.current = false;
			setPending(false);
		}
	};

	const saveTopics = () => {
		const patch: UpdateNotificationSettingsDto = {};
		for (const [index, topic] of TOPICS.entries())
			patch[topic.email] = topics[index];
		return update.mutateAsync({ body: patch });
	};

	const save = async () => {
		await saveTopics();
		await queryClient.invalidateQueries({
			queryKey: notificationsControllerSettingsOptions().queryKey,
		});
		onNext();
	};

	const sendCode = async () => {
		await requestEmail.mutateAsync({ body: { email: normalizedAddress } });
		setSentAddress(normalizedAddress);
		setCode("");
		setStage("confirmation");
	};

	const goTo = (next: typeof stage) => {
		setError(null);
		setStage(next);
	};

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (stage === "topics" && hasTopics && !addressConfirmed) {
			goTo("address");
			return;
		}
		void run(async () => {
			if (stage === "confirmation") {
				// Confirming the first address starts delivery, so the choices have to
				// be there first.
				if (!settings.emailVerified) await saveTopics();
				await confirmEmail.mutateAsync({ body: { code: code.trim() } });
				setConfirmedAddress(normalizedAddress);
				// Verification succeeded even if the subsequent save needs a retry.
				setStage("address");
			} else if (stage === "address" && !addressConfirmed) {
				if (sentAddress === normalizedAddress) setStage("confirmation");
				else await sendCode();
				return;
			}
			await save();
		});
	};

	let title = "Stay in the loop";
	let body: ReactNode =
		"Here’s what we can email you. Turn off anything you don’t want.";
	let action = hasTopics ? "Email me updates" : "Continue without updates";
	if (stage === "address") {
		title = "Where should we email you?";
		body = addressConfirmed
			? "This address is already confirmed."
			: "We’ll send a six-digit code to confirm your address.";
		action = addressConfirmed ? "Continue" : "Send code";
	} else if (stage === "confirmation") {
		title = "Check your inbox";
		body = `Enter the six-digit code sent to ${sentAddress}.`;
		action = "Confirm and continue";
	}

	return (
		<form className="card space-y-6 p-5 sm:p-7" onSubmit={submit}>
			<div>
				<h2 className="mb-2 font-semibold text-2xl">{title}</h2>
				<p className="text-(--foreground-muted) text-sm">{body}</p>
			</div>
			{stage === "topics" ? (
				<div className="space-y-2.5">
					{TOPICS.map((topic, index) => (
						<TopicCard
							key={topic.email}
							topic={topic}
							checked={topics[index]}
							disabled={pending}
							onChange={(checked) =>
								setTopics((current) =>
									current.map((value, i) => (i === index ? checked : value)),
								)
							}
						/>
					))}
					{addressConfirmed && hasTopics ? (
						<p className="pt-2 text-(--foreground-muted) text-sm">
							Sending to {address}.{" "}
							<button
								type="button"
								className="font-medium text-(--foreground) underline"
								disabled={pending}
								onClick={() => goTo("address")}
							>
								Use a different email
							</button>
						</p>
					) : null}
				</div>
			) : stage === "address" ? (
				<input
					type="email"
					required
					aria-label="Notification email address"
					autoComplete="email"
					value={address}
					onChange={(event) => {
						setAddress(event.target.value);
						setError(null);
					}}
					disabled={pending}
					className={FIELD}
					placeholder="you@example.com"
				/>
			) : (
				<div className="space-y-3">
					<input
						type="text"
						required
						inputMode="numeric"
						autoComplete="one-time-code"
						pattern="\d{6}"
						maxLength={6}
						aria-label="Six-digit confirmation code"
						value={code}
						onChange={(event) => setCode(event.target.value)}
						disabled={pending}
						className={FIELD}
						placeholder="Six-digit code"
					/>
					<p className="text-(--foreground-muted) text-sm">
						The code expires after 10 minutes.{" "}
						<button
							type="button"
							className="font-medium text-(--foreground) underline"
							disabled={pending}
							onClick={() => void run(sendCode)}
						>
							Send a new code
						</button>
					</p>
				</div>
			)}
			<div className="space-y-2">
				{error ? (
					<p role="alert" className="text-(--destructive) text-sm">
						{error}
					</p>
				) : null}
				<button
					type="submit"
					className="btn btn-primary w-full"
					disabled={pending}
					aria-busy={pending}
				>
					{action}
				</button>
				{stage !== "topics" ? (
					<button
						type="button"
						className="btn btn-secondary w-full"
						disabled={pending}
						onClick={() =>
							goTo(stage === "confirmation" ? "address" : "topics")
						}
					>
						Back
					</button>
				) : null}
				<button
					type="button"
					className="btn btn-ghost w-full"
					disabled={pending}
					onClick={onNext}
				>
					Not now
				</button>
			</div>
		</form>
	);
}
