import {
	createContext,
	lazy,
	type MouseEvent,
	type ReactNode,
	Suspense,
	useContext,
	useRef,
	useState,
} from "react";
import { Dialog, DialogContent, DialogTitle } from "#/components/ui/dialog";

const Content = lazy(async () => ({
	default: (await import("./ReleaseNotes")).ReleaseNotesPage,
}));
const OpenNotes = createContext<((slug?: string) => void) | null>(null);

export function useOpenReleaseNotes() {
	return useContext(OpenNotes);
}

export function useReleaseNotesLink() {
	const open = useOpenReleaseNotes();
	return (event: MouseEvent, slug?: string) => {
		if (
			!open ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		event.preventDefault();
		open(slug);
	};
}

export function ReleaseNotesProvider({ children }: { children: ReactNode }) {
	const trigger = useRef<HTMLElement | null>(null);
	const [view, setView] = useState<{ slug?: string } | null>(null);
	return (
		<OpenNotes.Provider
			value={(slug) => {
				if (!view && document.activeElement instanceof HTMLElement)
					trigger.current = document.activeElement;
				setView({ slug });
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
						if (trigger.current?.isConnected) {
							event.preventDefault();
							trigger.current.focus();
						}
					}}
					aria-describedby={undefined}
					className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
				>
					<DialogTitle className="border-(--border) border-b px-6 py-4 pr-12">
						What’s new
					</DialogTitle>
					<div
						key={view?.slug}
						className="min-h-0 overflow-y-auto overscroll-contain p-6"
					>
						<Suspense fallback={<output>Loading release notes…</output>}>
							{view && <Content slug={view.slug} embedded />}
						</Suspense>
					</div>
				</DialogContent>
			</Dialog>
		</OpenNotes.Provider>
	);
}
