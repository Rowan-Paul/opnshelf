import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { AccountDeletionJobDto } from "../../users/dto/user-settings.dto";

export class UserDto {
	@ApiProperty({ description: "User DID (decentralized identifier)" })
	did: string;

	@ApiProperty({ description: "User handle (e.g., user.bsky.social)" })
	handle: string;

	@ApiProperty({ description: "Display name", nullable: true, type: String })
	displayName: string | null;

	@ApiProperty({
		description: "Opnshelf profile avatar URL",
		nullable: true,
		type: String,
	})
	avatar: string | null;

	@ApiProperty({
		description: "When onboarding was completed",
		nullable: true,
		type: String,
	})
	onboardingCompletedAt: string | null;

	@ApiProperty({ description: "Whether this user should complete onboarding" })
	needsOnboarding: boolean;

	@ApiProperty({
		description: "When the account's email was verified",
		nullable: true,
		type: String,
	})
	emailVerifiedAt: string | null;

	@ApiProperty({
		description:
			"Whether this user must verify their email before writing records",
	})
	needsEmailVerification: boolean;

	@ApiProperty({
		description: "Bluesky profile URL",
		nullable: true,
		type: String,
	})
	blueskyProfileUrl: string | null;

	@ApiProperty({
		description: "Tangled profile URL",
		nullable: true,
		type: String,
	})
	tangledProfileUrl: string | null;

	@ApiProperty({
		description: "Whether Bluesky link is shown on public profile",
	})
	showBlueskyOnProfile: boolean;

	@ApiProperty({
		description: "Whether Tangled link is shown on public profile",
	})
	showTangledOnProfile: boolean;

	@ApiProperty({
		description: "Whether the user's Atmochi is shown on public profile",
	})
	showAtmochiOnProfile: boolean;

	@ApiPropertyOptional({
		description:
			"Current or most recent account deletion job, or null when none exists. A client that does not get this field asks /users/me/account-deletion.",
		nullable: true,
		type: AccountDeletionJobDto,
	})
	accountDeletion?: AccountDeletionJobDto | null;
}
