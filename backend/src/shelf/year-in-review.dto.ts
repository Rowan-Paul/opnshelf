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

export class YearInReviewTopTitleDto extends YearInReviewTitleDto {
	@ApiProperty({
		format: "date",
		description: "Day of the year's first Watch of it, like the other days",
	})
	firstDate!: string;
	@ApiProperty({
		format: "date",
		description: "Day of the year's last Watch of it",
	})
	lastDate!: string;
	@ApiProperty({
		type: [Number],
		description: "Watches per month, January first; always 12 entries",
	})
	monthWatches!: number[];
}

export class YearInReviewHighlightDto {
	@ApiProperty() title!: string;
	@ApiProperty({ description: "Path of the title's page in both clients" })
	path!: string;
	@ApiProperty({ type: String, nullable: true }) posterPath!: string | null;
	@ApiProperty({
		format: "date",
		description: "Calendar day in the User's own timezone, which stays private",
	})
	date!: string;
}

export class YearInReviewMonthDto {
	@ApiProperty({ minimum: 1, maximum: 12 }) month!: number;
	@ApiProperty() watches!: number;
	@ApiProperty({ description: "Distinct titles, including those left out" })
	titleCount!: number;
	@ApiProperty({
		type: [YearInReviewTitleDto],
		description:
			"The month's most-watched titles in the order they were first watched; watchCount covers the month",
	})
	titles!: YearInReviewTitleDto[];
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
	@ApiProperty({
		description:
			"Watches in the UTC calendar year, the one Year on Opnshelf counts",
	})
	utcYearWatches!: number;
	@ApiProperty({ description: "Distinct shows with an episode Watch" })
	showCount!: number;
	@ApiProperty({ description: "Days with at least one Watch" })
	activeDays!: number;
	@ApiProperty({ description: "Longest run of consecutive days in the year" })
	longestStreak!: number;
	@ApiProperty({
		type: String,
		format: "date",
		nullable: true,
		description: "First day of that run; the earliest run on a tie",
	})
	longestStreakStart!: string | null;
	@ApiProperty({
		type: ShelfActivityBucketDto,
		nullable: true,
		description: "Day with the most Watches; the earliest one on a tie",
	})
	busiestDay!: ShelfActivityBucketDto | null;
	@ApiProperty({
		type: [YearInReviewMonthDto],
		description: "Months with at least one Watch, earliest first",
	})
	months!: YearInReviewMonthDto[];
	@ApiProperty({
		type: [Number],
		description: "Watches per weekday, Monday first; always 7 entries",
	})
	weekdayWatches!: number[];
	@ApiProperty({
		type: [YearInReviewTopTitleDto],
		description: "Up to five shows with the most episode Watches",
	})
	topShows!: YearInReviewTopTitleDto[];
	@ApiProperty({
		type: [YearInReviewTopTitleDto],
		description: "Up to five movies, by the User's Rating and then by Watches",
	})
	topMovies!: YearInReviewTopTitleDto[];
	@ApiProperty({ type: YearInReviewHighlightDto, nullable: true })
	firstWatch!: YearInReviewHighlightDto | null;
	@ApiProperty({ type: YearInReviewHighlightDto, nullable: true })
	lastWatch!: YearInReviewHighlightDto | null;
}

export class YearInReviewHoursDto {
	@ApiProperty({
		type: [Number],
		description:
			"Watches per hour of the day in the User's timezone, midnight first; always 24 entries",
	})
	hourWatches!: number[];
	@ApiProperty({
		description: "Watches left out because only their day is known",
	})
	untimedWatches!: number;
}

export class YearOnOpnshelfTitleDto {
	@ApiProperty() mediaId!: string;
	@ApiProperty({ enum: ["movie", "show"] }) mediaType!: "movie" | "show";
	@ApiProperty() title!: string;
	@ApiProperty({ type: String, nullable: true }) posterPath!: string | null;
	@ApiProperty({ description: "Path of the title's page in both clients" })
	path!: string;
	@ApiProperty({ description: "Users who watched it in the year" })
	watchers!: number;
}

export class YearOnOpnshelfDto {
	@ApiProperty() year!: number;
	@ApiProperty({ description: "Users with a public Watch in the year" })
	watchers!: number;
	@ApiProperty() movieWatches!: number;
	@ApiProperty() episodeWatches!: number;
	@ApiProperty({ description: "Distinct movies and shows" })
	titleCount!: number;
	@ApiProperty({
		type: [YearOnOpnshelfTitleDto],
		description: "Up to three shows that at least two Users watched",
	})
	topShows!: YearOnOpnshelfTitleDto[];
	@ApiProperty({
		type: [YearOnOpnshelfTitleDto],
		description: "Up to three movies that at least two Users watched",
	})
	topMovies!: YearOnOpnshelfTitleDto[];
}
