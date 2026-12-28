import { CatchBoundary, useNavigate } from "@tanstack/react-router";
import {
	createContext,
	lazy,
	type MouseEvent,
	type ReactNode,
	Suspense,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { Dialog, DialogContent, DialogTitle } from "#/components/ui/dialog";

const Content = lazy(async () => ({
	default: (await import("./Changelogs")).ChangelogsContent,
}));
const OpenNotes = createContext<{
	open: (slug?: string) => void;
	isOpen: boolean;
} | null>(null);

export function useChangelogsDialog() {
	return useContext(OpenNotes);
}

export function useChangelogsLink() {
	const dialog = useChangelogsDialog();
	return (event: MouseEvent, slug?: string) => {
		if (
			!dialog ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		event.preventDefault();
		dialog.open(slug);
	};
}

export function ChangelogsProvider({ children }: { children: ReactNode }) {
	const trigger = useRef<HTMLElement | null>(null);
	const [view, setView] = useState<{ slug?: string } | null>(null);
	return (
		<OpenNotes.Provider
			value={{
				isOpen: !!view,
				open: (slug) => {
					if (!view && document.activeElement instanceof HTMLElement)
						trigger.current = document.activeElement;
					setView({ slug });
				},
			}}
		>
			{children}
			<Dialog
				open={!!view}
				onOpenChange={(open) => {
					if (!open) setView(null);
				}}
			>
				<DialogContent
					onCloseAutoFocus={(event) => {
						const target =
							trigger.current?.isConnected && trigger.current !== document.body
								? trigger.current
								: document.querySelector("main");
						if (target) {
							event.preventDefault();
							target.focus({ preventScroll: true });
						}
					}}
					aria-describedby={undefined}
					className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
				>
					<DialogTitle className="border-(--border) border-b px-6 py-4 pr-12">
						Changelogs
					</DialogTitle>
					<div
						key={view?.slug}
						className="min-h-0 overflow-y-auto overscroll-contain p-6"
					>
						<CatchBoundary
							getResetKey={() => 0}
							errorComponent={ChangelogsLoadError}
						>
							<Suspense fallback={<output>Loading changelogs…</output>}>
								{view && <Content slug={view.slug} />}
							</Suspense>
						</CatchBoundary>
					</div>
				</DialogContent>
			</Dialog>
		</OpenNotes.Provider>
	);
}

/** What a shared Changelog link renders: Home, with the dialog open over it. */
export function OpenChangelogs({ slug }: { slug?: string }) {
	const dialog = useChangelogsDialog();
	const navigate = useNavigate();
	const opened = useRef(false);
	useEffect(() => {
		if (!dialog || opened.current) return;
		opened.current = true;
		dialog.open(slug);
		void navigate({ to: "/", replace: true });
	}, [dialog, navigate, slug]);
	return <div className="min-h-dvh" />;
}

function ChangelogsLoadError() {
	return (
		<div role="alert" className="space-y-3">
			<p>Couldn’t load changelogs.</p>
			<button
				type="button"
				className="btn btn-primary"
				onClick={() => window.location.reload()}
			>
				Reload page
			</button>
		</div>
	);
}
