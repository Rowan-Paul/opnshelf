import {
	getErrorMessage,
	notificationsControllerConfirmEmailMutation,
	notificationsControllerRequestEmailMutation,
	notificationsControllerSettingsOptions,
} from "@opnshelf/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "#/components/ui/dialog";

/**
 * Button plus dialog for confirming the address email Notifications go to.
 * Closing the dialog keeps a sent code pending, so a viewer who leaves to
 * check their inbox reopens it on the code step.
 */
export function NotificationEmailDialog({
	verifiedEmail,
}: {
	/** The confirmed address, or null while there is none. */
	verifiedEmail: string | null;
}) {
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [code, setCode] = useState("");
	const [sentTo, setSentTo] = useState<string | null>(null);
	const requestEmail = useMutation({
		mutationKey: ["notifications", "email", "request"],
		...notificationsControllerRequestEmailMutation(),
	});
	const confirmEmail = useMutation({
		mutationKey: ["notifications", "email", "confirm"],
		...notificationsControllerConfirmEmailMutation(),
	});
	const pending = requestEmail.isPending || confirmEmail.isPending;

	const sendCode = async (address: string) => {
		try {
			await requestEmail.mutateAsync({ body: { email: address } });
			setCode("");
			setSentTo(address);
			toast.success("Confirmation code sent");
		} catch (error) {
			toast.error(getErrorMessage(error, "Could not send the code"));
		}
	};

	const verifyCode = async () => {
		try {
			await confirmEmail.mutateAsync({ body: { code } });
			setOpen(false);
			setSentTo(null);
			setCode("");
			setEmail("");
			toast.success("Email confirmed");
			await queryClient.invalidateQueries({
				queryKey: notificationsControllerSettingsOptions().queryKey,
			});
		} catch (error) {
			toast.error(getErrorMessage(error, "Could not confirm email"));
		}
	};

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (pending) return;
		void (sentTo ? verifyCode() : sendCode(email.trim()));
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button variant="outline">
					{sentTo
						? "Enter confirmation code"
						: verifiedEmail
							? "Use a different email"
							: "Add email address"}
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-md">
				<form onSubmit={submit} className="grid gap-4">
					<DialogHeader>
						<DialogTitle>
							{sentTo
								? "Confirm your email"
								: verifiedEmail
									? "Use a different email"
									: "Add email address"}
						</DialogTitle>
						<DialogDescription className="break-words">
							{sentTo
								? "Enter the six-digit code we sent you. It expires after 10 minutes."
								: verifiedEmail
									? `We’ll send a code to confirm the new address. Until then, emails keep going to ${verifiedEmail}.`
									: "We’ll send a code to confirm your address."}
						</DialogDescription>
					</DialogHeader>
					{sentTo ? (
						<div className="space-y-3">
							<div className="flex items-baseline justify-between gap-3 text-sm">
								<span className="min-w-0 break-words font-medium">
									{sentTo}
								</span>
								<Button
									type="button"
									variant="link"
									className="h-auto p-0"
									aria-label="Change email address"
									disabled={pending}
									onClick={() => {
										setCode("");
										setSentTo(null);
									}}
								>
									Change
								</Button>
							</div>
							<input
								key="code"
								type="text"
								inputMode="numeric"
								autoComplete="one-time-code"
								aria-label="Six-digit confirmation code"
								maxLength={6}
								value={code}
								onChange={(event) =>
									setCode(event.target.value.replace(/\D/g, ""))
								}
								className="input w-full"
								placeholder="Six-digit code"
								autoFocus
							/>
							<p className="text-muted-foreground text-sm">
								Didn’t get it?{" "}
								<Button
									type="button"
									variant="link"
									className="h-auto p-0"
									disabled={pending}
									onClick={() => void sendCode(sentTo)}
								>
									{requestEmail.isPending ? "Sending…" : "Resend code"}
								</Button>
							</p>
						</div>
					) : (
						<input
							key="email"
							type="email"
							required
							autoComplete="email"
							aria-label="Notification email address"
							value={email}
							onChange={(event) => setEmail(event.target.value)}
							className="input w-full"
							placeholder="you@example.com"
						/>
					)}
					<DialogFooter>
						<DialogClose asChild>
							<Button type="button" variant="ghost">
								Cancel
							</Button>
						</DialogClose>
						{sentTo ? (
							<Button type="submit" disabled={code.length !== 6 || pending}>
								{confirmEmail.isPending ? "Confirming…" : "Confirm email"}
							</Button>
						) : (
							<Button type="submit" disabled={!email.trim() || pending}>
								{requestEmail.isPending
									? "Sending code…"
									: "Send confirmation code"}
							</Button>
						)}
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
