import { ApiProperty } from "@nestjs/swagger";
import { ShelfActivityBucketDto } from "./shelf.dto";

export class YearInReviewTitleDto {
	@ApiProperty() mediaId!: string;
	@ApiProperty({ enum: ["movie", "show"] }) mediaType!: "movie" | "show";
	@ApiProperty() title!: string;
	@ApiProperty({ type: String, nullable: true }) posterPath!: string | null;
	@ApiProperty({ description: "Path of the title's page in both clients" })
	path!: string;
	@ApiProperty({
		description: "Movie Watches, or episode Watches for a show, in the year",
	})
	watchCount!: number;
	@ApiProperty({
		type: Number,
		nullable: true,
		description: "The User's own Rating (1-10); always null for a show",
	})
	rating!: number | null;
}

export class YearInReviewHighlightDto {
	@ApiProperty() title!: string;
	@ApiProperty({ description: "Path of the title's page in both clients" })
	path!: string;
	@ApiProperty({
		format: "date",
		description: "Calendar day in the User's own timezone, which stays private",
	})
	date!: string;
}

export class YearInReviewDto {
	@ApiProperty() year!: number;
	@ApiProperty({
		type: [Number],
		description: "Years with at least one dated Watch, newest first",
	})
	years!: number[];
	@ApiProperty() movieWatches!: number;
	@ApiProperty() episodeWatches!: number;
	@ApiProperty({ description: "Distinct shows with an episode Watch" })
	showCount!: number;
	@ApiProperty({ description: "Days with at least one Watch" })
	activeDays!: number;
	@ApiProperty({ description: "Longest run of consecutive days in the year" })
	longestStreak!: number;
	@ApiProperty({
		type: ShelfActivityBucketDto,
		nullable: true,
		description: "Day with the most Watches; the earliest one on a tie",
	})
	busiestDay!: ShelfActivityBucketDto | null;
	@ApiProperty({
		type: [Number],
		description: "Watches per month, January first; always 12 entries",
	})
	monthlyWatches!: number[];
	@ApiProperty({
		type: [YearInReviewTitleDto],
		description: "Up to five shows with the most episode Watches",
	})
	topShows!: YearInReviewTitleDto[];
	@ApiProperty({
		type: [YearInReviewTitleDto],
		description: "Up to five movies, by the User's Rating and then by Watches",
	})
	topMovies!: YearInReviewTitleDto[];
	@ApiProperty({ type: YearInReviewHighlightDto, nullable: true })
	firstWatch!: YearInReviewHighlightDto | null;
	@ApiProperty({ type: YearInReviewHighlightDto, nullable: true })
	lastWatch!: YearInReviewHighlightDto | null;
}
