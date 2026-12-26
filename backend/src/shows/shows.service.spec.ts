import { mockEnvironment } from "../../test/env";
import { BackendEnv } from "../config/env.schema";
import { Test, type TestingModule } from "@nestjs/testing";

vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

import { ColorExtractionService } from "../movies/color-extraction.service";
import { PrismaService } from "../prisma/prisma.service";
import { EpisodeWatchService } from "./episode-watch.service";
import { ShowCatalogueService } from "./show-catalogue.service";
import { ShowProgressService } from "./show-progress.service";
import { ShowsService } from "./shows.service";
import { ShowsTmdbService } from "./shows-tmdb.service";

const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("ShowsService", () => {
	let service: ShowsService;
	let showsTmdb: ShowsTmdbService;
	let catalogue: ShowCatalogueService;

	const mockPrismaService = {};

	const mockBackendEnv = mockEnvironment({
		get: vi.fn((key: string) => {
			if (key === "TMDB_API_KEY") return "test-api-key";
			return undefined;
		}),
	});

	const mockColorExtractionService = {
		extractColorsFromPoster: vi.fn(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();
		mockFetch.mockReset();

		const module: TestingModule = await Test.createTestingModule({
			providers: [
				ShowsService,
				ShowsTmdbService,
				ShowCatalogueService,
				ShowProgressService,
				EpisodeWatchService,
				{ provide: PrismaService, useValue: mockPrismaService },
				{ provide: BackendEnv, useValue: mockBackendEnv },
				{
					provide: ColorExtractionService,
					useValue: mockColorExtractionService,
				},
			],
		}).compile();

		service = module.get<ShowsService>(ShowsService);
		showsTmdb = module.get<ShowsTmdbService>(ShowsTmdbService);
		catalogue = module.get<ShowCatalogueService>(ShowCatalogueService);
	});

	describe("delegation", () => {
		const sentinel = { delegated: true };

		it("gets public episode navigation from TMDB without reading the catalogue", async () => {
			const tmdbContext = vi
				.spyOn(showsTmdb, "getEpisodeContext")
				.mockResolvedValue(sentinel as never);
			const localContext = vi.spyOn(catalogue, "getEpisodeContextLocal");

			await expect(service.getEpisodeContext("123", 1, 2)).resolves.toBe(
				sentinel,
			);
			expect(tmdbContext).toHaveBeenCalledWith("123", 1, 2);
			expect(localContext).not.toHaveBeenCalled();
		});
	});
});
