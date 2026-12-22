import { ApiProperty } from "@nestjs/swagger";
import { ValidateIf } from "class-validator";
import { IsTimestamp } from "./is-timestamp";

export class UpdateWatchDateDto {
	@ApiProperty({
		type: String,
		format: "date-time",
		nullable: true,
		description:
			"Watch date and time, or null for No date. Must not be in the future.",
	})
	@ValidateIf((_object, value) => value !== null)
	@IsTimestamp()
	watchedAt!: string | null;
}
