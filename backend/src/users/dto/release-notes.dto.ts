import { ApiProperty } from "@nestjs/swagger";
import { IsTimestamp } from "../../common/is-timestamp";

export class ReleaseNotesReadStateDto {
	@ApiProperty({
		description: "Release Notes published through this UTC timestamp are read",
		format: "date-time",
	})
	readThrough!: string;
}
export class MarkReleaseNotesReadDto {
	@ApiProperty({
		description: "Publication timestamp of the newest entry actually displayed",
		format: "date-time",
	})
	@IsTimestamp()
	readThrough!: string;
}
