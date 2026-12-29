import type { PrivacyStatusDto } from "@opnshelf/api";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PrivacySection } from "./privacy-section";

vi.mock("react-native-keyboard-controller", () => ({}));
vi.mock("@/components/ui/keyboard-sheet-modal", () => ({}));
vi.mock("lucide-react-native", () => ({
	X: () => null,
	Check: () => null,
	CircleAlert: () => null,
	ChevronDown: () => null,
	Globe: () => null,
	Lock: () => null,
}));

const mocks = vi.hoisted(() => ({
	data: undefined as PrivacyStatusDto | undefined,
	mutate: vi.fn(),
	refetch: vi.fn(),
	showDialog: vi.fn(),
	runAuthorizationUrl: vi.fn(),
	requestPermission: vi.fn(),
	authorize: undefined as (() => Promise<boolean>) | undefined,
	isError: false,
	mutationError: null as unknown,
}));
vi.mock("@opnshelf/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@opnshelf/api")>()),
	getErrorMessage: (await importOriginal<typeof import("@opnshelf/api")>())
		.getErrorMessage,
	authControllerPermissions: vi.fn(async () => ({
		data: { authorizationUrl: "https://pds.test/authorize" },
	})),
	usePrivacy: (authorize: () => Promise<boolean>) => {
		mocks.authorize = authorize;
		return {
			query: {
				data: mocks.data,
				isError: mocks.isError,
				refetch: mocks.refetch,
			},
			mutation: {
				mutate: mocks.mutate,
				isPending: false,
				isError: mocks.mutationError !== null,
				error: mocks.mutationError,
			},
			pendingKey: null,
		};
	},
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ runAuthorizationUrl: mocks.runAuthorizationUrl }),
}));
vi.mock("@/lib/auth-handoff", () => ({ beginHandoff: vi.fn() }));
vi.mock("@/components/settings/permission-request", () => ({
	usePermissionRequest: () => mocks.requestPermission,
}));
vi.mock("@/components/ui/dialog", () => ({
	useDialog: () => ({ showDialog: mocks.showDialog }),
}));
vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	return {
		Platform: { OS: "ios" },
		Pressable: (props: Record<string, unknown>) =>
			createElement("pressable", props, props.children as never),
		Modal: (props: Record<string, unknown>) =>
			props.visible
				? createElement("dialog", props, props.children as never)
				: null,
		ScrollView: (props: Record<string, unknown>) =>
			createElement("scroll", props, props.children as never),
		View: (props: Record<string, unknown>) =>
			createElement("view", props, props.children as never),
	};
});
// Hide the progress sheet on close without BottomSheetModal's animation.
vi.mock("@/components/ui/bottom-sheet-modal", async () => {
	const { Modal } = await import("react-native");
	return { BottomSheetModal: Modal };
});
vi.mock("react-native-safe-area-context", async () => {
	const { createElement } = await import("react");
	return {
		SafeAreaView: (props: Record<string, unknown>) =>
			createElement("safearea", props, props.children as never),
		useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
	};
});
vi.mock("@/components/ui/text", async () => {
	const { createElement } = await import("react");
	return {
		Text: (props: Record<string, unknown>) =>
			createElement("text", props, props.children as never),
	};
});
vi.mock("@/components/ui/button", async () => {
	const { createElement } = await import("react");
	return {
		Button: (props: Record<string, unknown>) => createElement("button", props),
	};
});
function render(onboarding = false, onContinue = vi.fn()) {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(
			<PrivacySection onboarding={onboarding} onContinue={onContinue} />,
		);
	});
	return renderer;
}
function button(renderer: ReactTestRenderer, label: string) {
	return renderer.root.find(
		(node) =>
			typeof node.type === "string" &&
			node.type === "button" &&
			node.props.label === label,
	);
}
beforeEach(() => {
	vi.clearAllMocks();
	mocks.isError = false;
	mocks.mutationError = null;
	mocks.runAuthorizationUrl.mockResolvedValue(false);
	mocks.requestPermission.mockResolvedValue(true);
	mocks.data = {
		availability: "available",
		authorized: true,
		listsDefaultVisibility: "public",
		alphaDetails: "Alpha",
		scopes: [
			{
				category: "watches",
				listRkey: null,
				label: "Watches",
				visibility: "public",
				migration: null,
			},
		],
	};
});
describe("Privacy Alpha mobile", () => {
	it("defaults onboarding to Public without writing", () => {
		const next = vi.fn();
		const renderer = render(true, next);
		expect(
			renderer.root.findAll(
				(node) => node.type === "button" && node.props.label === "Public",
			)[0].props.accessibilityState.selected,
		).toBe(true);
		act(() => button(renderer, "Continue").props.onPress());
		expect(next).toHaveBeenCalled();
		expect(mocks.mutate).not.toHaveBeenCalled();
	});
	it("shows category choices immediately in onboarding", () => {
		const renderer = render(true);
		const choices = renderer.root.findAll(
			(node) => node.type === "button" && node.props.label === "Private",
		);
		expect(choices.length).toBeGreaterThan(1);
		act(() => choices[0].props.onPress());
		expect(mocks.mutate).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "change",
				body: expect.objectContaining({
					category: "watches",
					visibility: "private",
				}),
			}),
		);
	});
	it("keeps onboarding usable when status fails", () => {
		mocks.data = undefined;
		mocks.isError = true;
		const next = vi.fn();
		const renderer = render(true, next);
		act(() =>
			button(renderer, "Continue without changing privacy").props.onPress(),
		);
		expect(next).toHaveBeenCalled();
		expect(mocks.mutate).not.toHaveBeenCalled();
	});
	it("asks how to apply a Lists choice before writing", () => {
		const renderer = render();
		const choice = renderer.root
			.findAll(
				(node) => node.type === "button" && node.props.label === "Private",
			)
			.at(-1);
		if (!choice) throw new Error("Lists choice missing");
		act(() => choice.props.onPress());
		expect(mocks.mutate).not.toHaveBeenCalled();
		const dialog = mocks.showDialog.mock.calls[0][0];
		act(() =>
			dialog.actions
				.find((action: { label: string }) => action.label === "New Lists only")
				.onDismiss(),
		);
		expect(mocks.mutate).toHaveBeenCalledWith({
			kind: "default",
			body: { category: "lists", visibility: "private" },
		});
	});
	it("confirms publication after choosing all Lists", () => {
		const renderer = render();
		const choice = renderer.root
			.findAll(
				(node) => node.type === "button" && node.props.label === "Public",
			)
			.at(-1);
		if (!choice) throw new Error("Lists choice missing");
		act(() => choice.props.onPress());
		act(() =>
			mocks.showDialog.mock.calls[0][0].actions
				.find((action: { label: string }) => action.label === "All Lists")
				.onDismiss(),
		);
		expect(mocks.mutate).not.toHaveBeenCalled();
		act(() =>
			mocks.showDialog.mock.calls[1][0].actions
				.find((action: { label: string }) => action.label === "Publish")
				.onDismiss(),
		);
		expect(renderer.root.findAllByType("dialog")).toHaveLength(1);
		expect(mocks.mutate).toHaveBeenCalledWith({
			kind: "allLists",
			body: {
				category: "lists",
				visibility: "public",
				publicationConfirmed: true,
			},
		});
	});

	it("opens List progress once per migration and respects dismissal across polls", () => {
		if (!mocks.data) throw new Error("Missing status");
		const scope = {
			category: "lists" as const,
			label: "Favorites",
			listRkey: "favorites",
			visibility: "public" as const,
			migration: {
				id: "first",
				target: "private" as const,
				status: "queued" as const,
				copied: 0,
				total: 3,
				error: null,
			},
		};
		mocks.data.scopes.push(scope);
		const renderer = render();
		expect(renderer.root.findAllByType("dialog")).toHaveLength(1);
		const dismiss = renderer.root.findByType("dialog").props.onDismiss;
		act(() => {
			renderer.root.findByType("dialog").props.onRequestClose();
			dismiss();
		});
		mocks.data = { ...mocks.data, scopes: [...mocks.data.scopes] };
		act(() => renderer.update(<PrivacySection />));
		expect(renderer.root.findAllByType("dialog")).toHaveLength(0);
		mocks.data = {
			...mocks.data,
			scopes: [{ ...scope, migration: { ...scope.migration, id: "second" } }],
		};
		act(() => renderer.update(<PrivacySection />));
		expect(renderer.root.findAllByType("dialog")).toHaveLength(1);
	});

	it("waits for the scope dialog to dismiss before starting Private authorization", () => {
		const renderer = render();
		const choice = renderer.root
			.findAll(
				(node) => node.type === "button" && node.props.label === "Private",
			)
			.at(-1);
		if (!choice) throw new Error("Lists choice missing");
		act(() => choice.props.onPress());
		const actions = mocks.showDialog.mock.calls[0][0].actions;
		const allLists = actions.find(
			(action: { label: string }) => action.label === "All Lists",
		);
		act(() => allLists.onPress?.());
		expect(mocks.mutate).not.toHaveBeenCalled();
		act(() => allLists.onDismiss());
		expect(mocks.mutate).toHaveBeenCalledWith({
			kind: "allLists",
			body: { category: "lists", visibility: "private" },
		});
		// Progress opens while acceptance checks are still pending.
		expect(renderer.root.findAllByType("dialog")).toHaveLength(1);
		if (!mocks.data) throw new Error("Missing status");
		mocks.data = {
			...mocks.data,
			scopes: [
				...mocks.data.scopes,
				{
					category: "lists",
					listRkey: "favorites",
					label: "Favorites",
					visibility: "public",
					migration: {
						id: "bulk",
						target: "private",
						status: "queued",
						copied: 0,
						total: 2,
						error: null,
					},
				},
			],
		};
		act(() => renderer.update(<PrivacySection />));
		expect(renderer.root.findAllByType("dialog")).toHaveLength(1);
		expect(JSON.stringify(renderer.toJSON())).toContain(
			"Making Favorites Private",
		);
		expect(
			renderer.root
				.findByType("dialog")
				.findAll(
					(node) => node.type === "button" && node.props.label === "Public",
				),
		).toHaveLength(0);
		const dismiss = renderer.root.findByType("dialog").props.onDismiss;
		act(() => {
			renderer.root
				.find((node) => String(node.type) === "pressable")
				.props.onPress();
			dismiss();
		});
		act(() => button(renderer, "Manage individual Lists").props.onPress());
		expect(JSON.stringify(renderer.toJSON())).toContain("Your Lists");
		expect(JSON.stringify(renderer.toJSON())).not.toContain("records copied");
	});

	it("does not suppress migrations when bulk publication is cancelled", () => {
		const renderer = render();
		act(() =>
			renderer.root
				.findAll(
					(node) => node.type === "button" && node.props.label === "Public",
				)
				.at(-1)
				?.props.onPress(),
		);
		const actions = mocks.showDialog.mock.calls[0][0].actions;
		act(() =>
			actions
				.find((action: { label: string }) => action.label === "All Lists")
				.onDismiss(),
		);
		// The publication dialog is dismissed without submitting Publish.
		expect(mocks.mutate).not.toHaveBeenCalled();
		if (!mocks.data) throw new Error("Missing status");
		mocks.data = {
			...mocks.data,
			scopes: [
				...mocks.data.scopes,
				{
					category: "lists",
					listRkey: "favorites",
					label: "Favorites",
					visibility: "public",
					migration: {
						id: "external",
						target: "private",
						status: "queued",
						copied: 0,
						total: 2,
						error: null,
					},
				},
			],
		};
		act(() => renderer.update(<PrivacySection />));
		expect(renderer.root.findAllByType("dialog")).toHaveLength(1);
	});

	it("shows a visible error dialog with the server reason rather than only inline text", () => {
		mocks.mutationError = {
			message: "Private access is unavailable on this PDS",
			statusCode: 400,
		};
		render();
		expect(mocks.showDialog).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Could not change privacy",
				description: "Private access is unavailable on this PDS",
			}),
		);
	});

	it("dismisses the List sheet before presenting authorization from an individual List", async () => {
		const renderer = render();
		act(() => button(renderer, "Manage individual Lists").props.onPress());
		const didDismiss = renderer.root.findByType("dialog").props.onDismiss;
		let authorization!: Promise<boolean>;
		await act(async () => {
			if (!mocks.authorize) throw new Error("Missing authorization callback");
			authorization = mocks.authorize();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(renderer.root.findAllByType("dialog")).toHaveLength(0);
		expect(mocks.runAuthorizationUrl).not.toHaveBeenCalled();
		await act(async () => {
			didDismiss();
			await authorization;
		});
		expect(mocks.runAuthorizationUrl).toHaveBeenCalledWith(
			"https://pds.test/authorize",
		);
	});

	it("explains Private access before opening the account host", async () => {
		render();
		mocks.requestPermission.mockResolvedValue(false);
		if (!mocks.authorize) throw new Error("Missing authorization callback");
		let authorized: boolean | undefined;
		await act(async () => {
			authorized = await mocks.authorize?.();
		});
		expect(mocks.requestPermission).toHaveBeenCalledWith("watches");
		expect(authorized).toBe(false);
		expect(mocks.runAuthorizationUrl).not.toHaveBeenCalled();
	});

	it("authorizes after a sheet was dismissed during the permission lookup", async () => {
		const renderer = render();
		act(() => button(renderer, "Manage individual Lists").props.onPress());
		const authorize = mocks.authorize;
		if (!authorize) throw new Error("Missing authorization callback");
		const sheet = renderer.root.findByType("dialog");
		act(() => {
			sheet.props.onRequestClose();
			sheet.props.onDismiss();
		});
		await act(async () => {
			void authorize();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(mocks.runAuthorizationUrl).toHaveBeenCalledOnce();
	});
	it("waits for a newly opened sheet even when authorization holds an older callback", async () => {
		const renderer = render();
		const authorize = mocks.authorize;
		if (!authorize) throw new Error("Missing authorization callback");
		act(() => button(renderer, "Manage individual Lists").props.onPress());
		const didDismiss = renderer.root.findByType("dialog").props.onDismiss;
		await act(async () => {
			void authorize();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(mocks.runAuthorizationUrl).not.toHaveBeenCalled();
		await act(async () => {
			didDismiss();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(mocks.runAuthorizationUrl).toHaveBeenCalledOnce();
	});

	it("dismisses the List sheet before showing a failed change and does not repeat it on polls", () => {
		const renderer = render();
		act(() => button(renderer, "Manage individual Lists").props.onPress());
		const didDismiss = renderer.root.findByType("dialog").props.onDismiss;
		mocks.mutationError = {
			statusCode: 409,
			message: "Another Watch operation is in progress. Try again.",
		};
		act(() => renderer.update(<PrivacySection />));
		expect(renderer.root.findAllByType("dialog")).toHaveLength(0);
		expect(mocks.showDialog).not.toHaveBeenCalled();
		act(() => didDismiss());
		expect(mocks.showDialog).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Could not change privacy",
				description:
					"Your account is still finishing another change. Please wait a moment, then try again.",
			}),
		);
		act(() => renderer.update(<PrivacySection />));
		expect(mocks.showDialog).toHaveBeenCalledOnce();
	});

	it("does not cover a bulk failure dialog with partially started migrations", () => {
		if (!mocks.data) throw new Error("Missing status");
		mocks.data.scopes.push({
			category: "lists",
			listRkey: "favorites",
			label: "Favorites",
			visibility: "public",
			migration: {
				id: "partial",
				target: "private",
				status: "queued",
				copied: 0,
				total: 3,
				error: null,
			},
		});
		mocks.mutationError = {
			statusCode: 409,
			message: "Another Watch operation is in progress. Try again.",
		};
		const renderer = render();
		expect(mocks.showDialog).toHaveBeenCalledOnce();
		expect(renderer.root.findAllByType("dialog")).toHaveLength(0);
		mocks.mutationError = null;
		act(() => renderer.update(<PrivacySection />));
		expect(renderer.root.findAllByType("dialog")).toHaveLength(0);
	});

	it("shows copy totals and finishing state", () => {
		if (!mocks.data) throw new Error("Missing status");
		mocks.data.scopes[0].migration = {
			id: "move",
			target: "private",
			status: "queued",
			copied: 3,
			total: 3,
			error: null,
		};
		const renderer = render();
		expect(JSON.stringify(renderer.toJSON())).toContain("3/3 records copied");
		expect(JSON.stringify(renderer.toJSON())).toContain("Finishing…");
	});

	it("shows a stopped change as stopped rather than running or complete", () => {
		if (!mocks.data) throw new Error("Missing status");
		mocks.data.scopes[0].migration = {
			id: "move",
			target: "private",
			status: "failed",
			copied: 1,
			total: 3,
			error: "Copy interrupted",
		};
		const renderer = render();
		const json = JSON.stringify(renderer.toJSON());
		expect(json).toContain("Visibility change stopped");
		expect(json).not.toContain("is Private");
		expect(button(renderer, "Done")).toBeTruthy();
		expect(button(renderer, "Resume")).toBeTruthy();
		expect(
			renderer.root.findAll(
				(node) =>
					node.type === "button" &&
					node.props.label === "Keep going in background",
			),
		).toHaveLength(0);
	});

	it("requires a publication confirmation", () => {
		const renderer = render();
		// The category row is the first Public button; the new-List default is separate.
		const publicButton = renderer.root.findAll(
			(node) =>
				typeof node.type === "string" &&
				node.type === "button" &&
				node.props.label === "Public",
		)[0];
		act(() => publicButton.props.onPress());
		expect(mocks.mutate).not.toHaveBeenCalled();
		const dialog = mocks.showDialog.mock.calls[0][0];
		act(() =>
			dialog.actions
				.find((action: { label: string }) => action.label === "Publish")
				.onDismiss(),
		);
		expect(mocks.mutate).toHaveBeenCalledWith(
			expect.objectContaining({
				body: expect.objectContaining({ publicationConfirmed: true }),
			}),
		);
	});
	it("waits for management to dismiss before showing progress on iOS", () => {
		const renderer = render();
		act(() => button(renderer, "Manage individual Lists").props.onPress());
		const dismiss = renderer.root.findByType("dialog").props.onDismiss;
		if (!mocks.data) throw new Error("Missing status");
		mocks.data = {
			...mocks.data,
			scopes: [
				{
					category: "lists",
					label: "Favorites",
					listRkey: "favorites",
					visibility: "public",
					migration: {
						id: "move",
						target: "private",
						status: "running",
						copied: 0,
						total: 2,
						error: null,
					},
				},
			],
		};
		act(() => renderer.update(<PrivacySection />));
		expect(renderer.root.findAllByType("dialog")).toHaveLength(0);
		act(() => dismiss());
		expect(JSON.stringify(renderer.toJSON())).toContain(
			"Making Favorites Private",
		);
		expect(button(renderer, "Keep going in background")).toBeTruthy();
		mocks.data = {
			...mocks.data,
			scopes: mocks.data.scopes.map((scope) => ({
				...scope,
				visibility: scope.migration?.target ?? scope.visibility,
				migration: null,
			})),
		};
		act(() => renderer.update(<PrivacySection />));
		expect(JSON.stringify(renderer.toJSON())).toContain("Favorites is Private");
		expect(JSON.stringify(renderer.toJSON())).toContain("2/2 records copied");
		expect(JSON.stringify(renderer.toJSON())).not.toContain(
			"Edits pause until it finishes.",
		);
		expect(button(renderer, "Done")).toBeTruthy();
	});
});

it("opens choices only for the List shown in its metadata control", () => {
	if (!mocks.data) throw new Error("Missing status");
	mocks.data.scopes = [
		{
			category: "lists",
			listRkey: "favorites",
			label: "Favorites",
			visibility: "public",
			migration: null,
		},
		{
			category: "lists",
			listRkey: "another",
			label: "Another",
			visibility: "private",
			migration: null,
		},
	];
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(<PrivacySection listRkey="favorites" />);
	});
	expect(renderer.root.findAllByType("dialog")).toHaveLength(0);
	const trigger = renderer.root.findByProps({
		accessibilityLabel: "List visibility: Public. Change visibility",
	});
	act(() => trigger.props.onPress());
	expect(mocks.showDialog).toHaveBeenCalledWith(
		expect.objectContaining({ title: "List visibility" }),
	);
	expect(JSON.stringify(mocks.showDialog.mock.calls)).not.toContain("Another");
	const action = mocks.showDialog.mock.calls[0][0].actions.find(
		(action: { label: string }) => action.label === "Make Private",
	);
	act(() => action.onDismiss());
	expect(mocks.mutate).toHaveBeenCalledWith({
		kind: "change",
		body: { category: "lists", listRkey: "favorites", visibility: "private" },
	});
});

it.each([
	"unsupported",
	"unavailable",
] as const)("hides privacy choices when Spaces is %s", (availability) => {
	if (!mocks.data) throw new Error("Missing Privacy fixture");
	mocks.data.availability = availability;
	const next = vi.fn();
	const renderer = render(true, next);
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "button" &&
				["Public", "Private", "Manage individual Lists"].includes(
					node.props.label,
				),
		),
	).toHaveLength(0);
	act(() =>
		renderer.root
			.find(
				(node) =>
					node.props.accessibilityLabel === "Check again" &&
					typeof node.props.onPress === "function",
			)
			.props.onPress(),
	);
	expect(mocks.refetch).toHaveBeenCalled();
	act(() => button(renderer, "Continue").props.onPress());
	expect(next).toHaveBeenCalled();
	expect(mocks.mutate).not.toHaveBeenCalled();
});
