import { IntegrationPermissionRow } from "#/components/settings/IntegrationPermissionRow";
import { Switch } from "#/components/ui/switch";
import { useAuth } from "#/lib/auth-context";
import {
	usePermissionChange,
	useUpdateSettings,
} from "./use-settings-mutations";

export function BlueskyCrossPostsSection() {
	const { userSettings } = useAuth();
	const { requestPermissionChange, isPending } = usePermissionChange();
	const updateSettingsMutation = useUpdateSettings();

	return (
		<section className="border-(--border) border-b p-5 sm:p-7">
			<div className="mb-1 flex items-center gap-2">
				<img src="/bluesky.svg" alt="" className="size-5" />
				<h2 className="font-semibold text-lg">Bluesky Cross-posts</h2>
			</div>
			<p className="mb-4 text-(--foreground-muted) text-sm">
				Connect once, then choose which Reviews should also appear on Bluesky,
				and whether your check-ins do.
			</p>
			<IntegrationPermissionRow
				integration="bluesky"
				name="Bluesky Cross-posts"
				description="Allow Opnshelf to post to Bluesky for Reviews you select, and for check-ins if you turn that on."
				connected={userSettings?.blueskyCrossPostEnabled ?? false}
				disabled={isPending}
				onConfirm={(action) => requestPermissionChange("bluesky", action)}
			/>
			{userSettings?.blueskyCrossPostEnabled && (
				<div className="mt-4 flex max-w-lg items-center justify-between gap-4">
					<div>
						<label
							htmlFor="bluesky-check-in-posts"
							className="font-medium text-sm"
						>
							Post check-ins
						</label>
						<p className="text-(--foreground-muted) text-sm">
							Post to Bluesky each time you start watching something. Only while
							your Shelf is Public.
						</p>
					</div>
					<Switch
						id="bluesky-check-in-posts"
						checked={userSettings.blueskyCheckInPosts ?? false}
						onCheckedChange={(checked) =>
							updateSettingsMutation.mutate({
								body: { blueskyCheckInPosts: checked },
							})
						}
						disabled={updateSettingsMutation.isPending}
					/>
				</div>
			)}
		</section>
	);
}
