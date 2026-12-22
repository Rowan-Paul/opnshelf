import {
	Body,
	Controller,
	Get,
	type INestApplication,
	Post,
	Query,
	ValidationPipe,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { MarkWatchedDto } from "../movies/dto/movie.dto";
import { ReleaseCalendarQueryDto } from "../shows/dto/show.dto";
import { dbDateOf } from "./time";

@Controller()
class DatesController {
	@Get("calendar")
	calendar(@Query() query: ReleaseCalendarQueryDto) {
		return query.startDate ? dbDateOf(query.startDate) : null;
	}

	@Post("watched")
	watched(@Body() body: MarkWatchedDto) {
		return body.watchedAt ? dbDateOf(body.watchedAt) : null;
	}
}

describe("IsTimestamp", () => {
	let app: INestApplication;

	beforeAll(async () => {
		const module = await Test.createTestingModule({
			controllers: [DatesController],
		}).compile();
		app = module.createNestApplication();
		app.useGlobalPipes(new ValidationPipe({ transform: true }));
		await app.init();
	});
	afterAll(() => app.close());

	const statuses = async (value: string) => {
		const server = app.getHttpServer();
		const calendar = await request(server)
			.get("/calendar")
			.query({ startDate: value });
		const watched = await request(server)
			.post("/watched")
			.send({ movieId: "1", watchedAt: value });
		return [calendar.status, watched.status];
	};

	it.each(["2026-02-30", "2026-01", "2026", "2026-W05", "soon"])(
		"answers 400 for %s, which the time module cannot read",
		async (value) => {
			expect(await statuses(value)).toEqual([400, 400]);
		},
	);

	it.each([
		"2026-02-28",
		"2026-02-28T20:15:00Z",
		"2026-02-28T20:15:00.123+02:00",
		"2026-02-28T20:15:00",
	])("accepts %s", async (value) => {
		expect(await statuses(value)).toEqual([200, 201]);
	});
});
