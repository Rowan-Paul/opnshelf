import {
	type UserDto,
	usersControllerGetProfileAtmochiOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, RefreshCw } from "lucide-react-native";
import { type ReactNode, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Linking,
	Pressable,
	Switch,
	View,
} from "react-native";
import { BlueskyMark } from "@/components/marks/BlueskyMark";
import { TangledMark } from "@/components/marks/TangledMark";
import { AtmochiSprite } from "@/components/profile/Atmochi";
import { AvatarEditor } from "@/components/profile/AvatarEditor";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useProfileSetup } from "@/lib/use-profile";
import { useThemeColors } from "@/theme/colors";

/** Amber primary used for active switches and accents, matching settings. */

/**
 * Post-onboarding profile editor: avatar (upload/remove), display name, and
 * Bluesky/Tangled/Atmochi visibility. Uses the exact same backend mutations
 * the web settings page uses, via the shared `useProfileSetup` hook.
 */
export function EditProfile({ user }: { user: UserDto }) {
	const colors = useThemeColors();
	const {
		updateProfile,
		uploadAvatar,
		deleteAvatar,
		refreshSocialLinks,
		pickAndUploadAvatar,
	} = useProfileSetup();

	// Display name — locally editable, saved explicitly via the Save button.
	const [displayName, setDisplayName] = useState(user.displayName ?? "");
	useEffect(() => {
		setDisplayName(user.displayName ?? "");
	}, [user.displayName]);

	// Social-link visibility — optimistic local state, persisted on toggle.
	const [showBluesky, setShowBluesky] = useState(user.showBlueskyOnProfile);
	const [showTangled, setShowTangled] = useState(user.showTangledOnProfile);
	useEffect(() => {
		setShowBluesky(user.showBlueskyOnProfile);
		setShowTangled(user.showTangledOnProfile);
	}, [user.showBlueskyOnProfile, user.showTangledOnProfile]);

	const [showAtmochi, setShowAtmochi] = useState(user.showAtmochiOnProfile);
	useEffect(() => {
		setShowAtmochi(user.showAtmochiOnProfile);
	}, [user.showAtmochiOnProfile]);
	const atmochiQuery = useQuery(
		usersControllerGetProfileAtmochiOptions({ path: { handle: user.handle } }),
	);
	const atmochi = atmochiQuery.data?.atmochi;

	const displayNameDirty = displayName !== (user.displayName ?? "");
	const saveDisabled = updateProfile.isPending || !displayNameDirty;

	return (
		<View className="gap-6">
			{/* Avatar */}
			<AvatarEditor
				avatarUrl={user.avatar}
				uploading={uploadAvatar.isPending}
				removing={deleteAvatar.isPending}
				onPick={pickAndUploadAvatar}
				onRemove={() => deleteAvatar.mutate({})}
			/>

			{/* Display name */}
			<View className="gap-2">
				<TextField
					label="Display name"
					value={displayName}
					onChangeText={setDisplayName}
					placeholder="Your display name"
					autoCapitalize="words"
				/>
				<Button
					label="Save"
					size="sm"
					className="self-start"
					loading={updateProfile.isPending}
					disabled={saveDisabled}
					onPress={() =>
						updateProfile.mutate({
							body: { displayName: displayName || undefined },
						})
					}
				/>
			</View>

			{/* Handle (read-only) */}
			<View className="gap-1.5">
				<Text className="font-medium text-foreground text-sm">Handle</Text>
				<View className="rounded-lg border border-border bg-background-subtle px-4 py-3">
					<Text className="text-[16px] text-muted-foreground">
						@{user.handle}
					</Text>
				</View>
				<Text className="text-muted-foreground text-xs">
					Your handle comes from the account you signed in with.
				</Text>
			</View>

			{/* Social links */}
			<View className="gap-4">
				<View className="flex-row items-center justify-between">
					<Text className="font-medium text-foreground text-sm">
						Social links
					</Text>
					<Pressable
						onPress={() => refreshSocialLinks.mutate({})}
						disabled={refreshSocialLinks.isPending}
						className="flex-row items-center gap-1.5"
						style={{ opacity: refreshSocialLinks.isPending ? 0.6 : 1 }}
						hitSlop={8}
					>
						{refreshSocialLinks.isPending ? (
							<ActivityIndicator size="small" color={colors.accent} />
						) : (
							<RefreshCw color={colors.accent} size={14} />
						)}
						<Text className="text-accent-text text-sm">Refresh</Text>
					</Pressable>
				</View>
				<Text className="text-muted-foreground text-xs leading-5">
					We find your Bluesky and Tangled accounts and your Atmochi
					automatically. What you turn on is shown on your Opnshelf profile.
				</Text>

				<SocialLinkRow
					name="Bluesky"
					icon={<BlueskyMark />}
					profileUrl={user.blueskyProfileUrl}
					value={showBluesky}
					disabled={updateProfile.isPending || !user.blueskyProfileUrl}
					onValueChange={(checked) => {
						setShowBluesky(checked);
						updateProfile.mutate({ body: { showBlueskyOnProfile: checked } });
					}}
				/>

				<SocialLinkRow
					name="Tangled"
					icon={<TangledMark />}
					profileUrl={user.tangledProfileUrl}
					value={showTangled}
					disabled={updateProfile.isPending || !user.tangledProfileUrl}
					onValueChange={(checked) => {
						setShowTangled(checked);
						updateProfile.mutate({ body: { showTangledOnProfile: checked } });
					}}
				/>

				<SocialLinkRow
					name="Atmochi"
					icon={
						<AtmochiSprite
							spriteSheet={atmochi?.spriteSheet ?? null}
							scale={1}
						/>
					}
					switchLabel="Show Atmochi on your profile"
					profileUrl={atmochi?.url ?? null}
					linkLabel={atmochi ? `View ${atmochi.name}` : undefined}
					missingLabel={
						atmochiQuery.isPending
							? "Checking…"
							: atmochiQuery.isError
								? "Couldn't check right now"
								: undefined
					}
					value={showAtmochi}
					// Turning it off always works, even when the pet is gone.
					disabled={updateProfile.isPending || (!atmochi && !showAtmochi)}
					onValueChange={(checked) => {
						setShowAtmochi(checked);
						updateProfile.mutate(
							{ body: { showAtmochiOnProfile: checked } },
							{ onError: () => setShowAtmochi(!checked) },
						);
					}}
				/>
			</View>
		</View>
	);
}

/** A single social-link entry: name, view-profile link (or "Not found"), toggle. */
function SocialLinkRow({
	name,
	icon,
	switchLabel = `Show ${name} link on your profile`,
	profileUrl,
	linkLabel = "View profile",
	missingLabel = "Not found",
	value,
	disabled,
	onValueChange,
}: {
	name: string;
	icon?: ReactNode;
	switchLabel?: string;
	profileUrl: string | null;
	linkLabel?: string;
	missingLabel?: string;
	value: boolean;
	disabled: boolean;
	onValueChange: (checked: boolean) => void;
}) {
	const colors = useThemeColors();
	return (
		<View className="flex-row items-center justify-between rounded-lg border border-border p-3">
			{icon ? <View className="mr-3 w-6 items-center">{icon}</View> : null}
			<View className="flex-1 gap-0.5">
				<Text className="font-medium text-foreground text-sm">{name}</Text>
				{profileUrl ? (
					<Pressable
						onPress={() => {
							Linking.openURL(profileUrl).catch(() => {});
						}}
						className="flex-row items-center gap-1"
						hitSlop={6}
					>
						<Text className="shrink text-accent-text text-xs" numberOfLines={1}>
							{linkLabel}
						</Text>
						<ExternalLink color={colors.accent} size={12} />
					</Pressable>
				) : (
					<Text className="text-muted-foreground text-xs">{missingLabel}</Text>
				)}
			</View>
			<Switch
				accessibilityLabel={switchLabel}
				value={value}
				onValueChange={onValueChange}
				disabled={disabled}
				trackColor={{ false: colors.borderStrong, true: colors.accent }}
				thumbColor="#ffffff"
			/>
		</View>
	);
}
