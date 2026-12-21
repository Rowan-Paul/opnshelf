import {
	type HotkeyChord,
	useFormatForDisplay,
	useHotkey,
	useSuspendCharacterKeys,
} from "@tanstack/react-hotkeys";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { isOverlayOpen } from "#/lib/keyboard-shortcuts";

const STORAGE_KEY = "single-key-shortcuts";

const SHORTCUTS: { label: string; keys: HotkeyChord[] }[] = [
	{ label: "Search", keys: ["Mod+K"] },
	{
		label: "Previous or next season, episode or Calendar page",
		keys: ["ArrowLeft", "ArrowRight"],
	},
	{ label: "Save a note or review, or send feedback", keys: ["Mod+Enter"] },
	{ label: "Show keyboard shortcuts", keys: ["?"] },
];

const OpenShortcuts = createContext<() => void>(() => {});

export function useOpenKeyboardShortcuts() {
	return useContext(OpenShortcuts);
}

/** Owns the Keyboard Shortcuts overview and the ? key that opens it. */
export function KeyboardShortcutsProvider({
	enabled,
	children,
}: {
	enabled: boolean;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const openerRef = useRef<Element | null>(null);
	const openOverview = () => {
		openerRef.current = document.activeElement;
		setOpen(true);
	};
	const [suspended, setSuspended] = useSuspendCharacterKeys();

	useEffect(() => {
		try {
			if (localStorage.getItem(STORAGE_KEY) === "off") setSuspended(true);
		} catch {
			// Storage is blocked; the shortcuts stay on.
		}
	}, [setSuspended]);

	useHotkey("?", openOverview, {
		enabled: () => enabled && !isOverlayOpen(),
	});

	const changeSingleKeys = (on: boolean) => {
		setSuspended(!on);
		try {
			localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
		} catch {
			// Storage is blocked; the choice lasts until the page reloads.
		}
	};

	return (
		<OpenShortcuts.Provider value={openOverview}>
			{children}
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent
					className="sm:max-w-md"
					onCloseAutoFocus={(event) => {
						// There is no trigger for Radix to return focus to. Opened from
						// search, the opener is gone by now.
						event.preventDefault();
						const opener = openerRef.current;
						const target =
							opener instanceof HTMLElement &&
							opener.isConnected &&
							opener !== document.body
								? opener
								: document.querySelector("main");
						target?.focus({ preventScroll: true });
					}}
				>
					<DialogHeader>
						<DialogTitle>Keyboard shortcuts</DialogTitle>
						<DialogDescription className="sr-only">
							The keyboard shortcuts you can use in Opnshelf.
						</DialogDescription>
					</DialogHeader>
					<ShortcutList />
					<label className="flex items-start gap-3 border-(--border) border-t pt-4 text-sm">
						<input
							type="checkbox"
							checked={!suspended}
							onChange={(event) => changeSingleKeys(event.target.checked)}
							className="mt-0.5 size-4 accent-(--accent)"
						/>
						<span>
							Single-key shortcuts
							<span className="mt-0.5 block text-(--foreground-muted) text-xs">
								Turn this off if ? opens this by accident. You can still open it
								from Search.
							</span>
						</span>
					</label>
				</DialogContent>
			</Dialog>
		</OpenShortcuts.Provider>
	);
}

function ShortcutList() {
	const formatForDisplay = useFormatForDisplay();
	return (
		<dl className="flex flex-col gap-3 text-sm">
			{SHORTCUTS.map(({ label, keys }) => (
				<div key={label} className="flex items-center justify-between gap-4">
					<dt>{label}</dt>
					<dd className="flex shrink-0 gap-1">
						{keys.map((key) => (
							<kbd
								key={key}
								className="rounded border border-(--border-strong) bg-(--background-subtle) px-1.5 py-0.5 font-medium font-mono text-(--foreground-muted) text-xs"
							>
								{formatForDisplay(key)}
							</kbd>
						))}
					</dd>
				</div>
			))}
		</dl>
	);
}
