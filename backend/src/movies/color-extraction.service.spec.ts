import type { Mock } from "vitest";
import { Logger } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { ColorExtractionService } from "./color-extraction.service";

// Mock the jimp module
vi.mock("jimp", () => ({
	Jimp: {
		read: vi.fn(),
	},
}));

import { Jimp } from "jimp";

function hexToRgb(hex: string): { r: number; g: number; b: number } {
	const cleanHex = hex.replace("#", "");
	return {
		r: Number.parseInt(cleanHex.slice(0, 2), 16),
		g: Number.parseInt(cleanHex.slice(2, 4), 16),
		b: Number.parseInt(cleanHex.slice(4, 6), 16),
	};
}

function getRelativeLuminance(color: {
	r: number;
	g: number;
	b: number;
}): number {
	const toLinear = (value: number): number => {
		const normalized = value / 255;
		return normalized <= 0.03928
			? normalized / 12.92
			: ((normalized + 0.055) / 1.055) ** 2.4;
	};

	return (
		0.2126 * toLinear(color.r) +
		0.7152 * toLinear(color.g) +
		0.0722 * toLinear(color.b)
	);
}

function getContrastRatio(
	foregroundHex: string,
	backgroundHex: string,
): number {
	const foregroundLuminance = getRelativeLuminance(hexToRgb(foregroundHex));
	const backgroundLuminance = getRelativeLuminance(hexToRgb(backgroundHex));
	const lighter = Math.max(foregroundLuminance, backgroundLuminance);
	const darker = Math.min(foregroundLuminance, backgroundLuminance);
	return (lighter + 0.05) / (darker + 0.05);
}

describe("ColorExtractionService", () => {
	let service: ColorExtractionService;
	const fetchMock = vi.fn();

	beforeEach(async () => {
		vi.clearAllMocks();
		fetchMock.mockImplementation(async () => new Response("poster"));
		vi.stubGlobal("fetch", fetchMock);

		const module: TestingModule = await Test.createTestingModule({
			providers: [ColorExtractionService],
		}).compile();

		service = module.get<ColorExtractionService>(ColorExtractionService);

		// Spy on logger to suppress expected errors
		vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	describe("extractColorsFromPoster", () => {
		it("should return null when posterPath is null", async () => {
			const result = await service.extractColorsFromPoster(null);
			expect(result).toBeNull();
			expect(Jimp.read).not.toHaveBeenCalled();
		});

		it("should extract colors from poster successfully", async () => {
			// Mock pixel data with distinct colors
			const mockPixels = new Uint8ClampedArray(60000); // 100 * 150 * 4
			// Set some pixels with distinct colors
			// Red pixel
			mockPixels[0] = 200;
			mockPixels[1] = 50;
			mockPixels[2] = 50;
			mockPixels[3] = 255;

			// Blue pixel
			mockPixels[12] = 50;
			mockPixels[13] = 50;
			mockPixels[14] = 200;
			mockPixels[15] = 255;

			// Green pixel
			mockPixels[24] = 50;
			mockPixels[25] = 200;
			mockPixels[26] = 50;
			mockPixels[27] = 255;

			// Yellow pixel
			mockPixels[36] = 200;
			mockPixels[37] = 200;
			mockPixels[38] = 50;
			mockPixels[39] = 255;

			const mockImage = {
				resize: vi.fn().mockReturnThis(),
				bitmap: {
					data: mockPixels,
				},
			};
			(Jimp.read as Mock).mockResolvedValue(mockImage);

			const result = await service.extractColorsFromPoster("/poster.jpg");

			expect(fetchMock).toHaveBeenCalledWith(
				"https://image.tmdb.org/t/p/w342/poster.jpg",
				{ signal: expect.any(AbortSignal) },
			);
			expect(mockImage.resize).toHaveBeenCalledWith({ w: 100, h: 150 });

			// Result should be a ColorPalette with 4 colors
			expect(result).toBeDefined();
			expect(result).toHaveProperty("primary");
			expect(result).toHaveProperty("secondary");
			expect(result).toHaveProperty("accent");
			expect(result).toHaveProperty("muted");

			// All values should be hex color strings
			expect(result?.primary).toMatch(/^#[0-9a-fA-F]{6}$/);
			expect(result?.secondary).toMatch(/^#[0-9a-fA-F]{6}$/);
			expect(result?.accent).toMatch(/^#[0-9a-fA-F]{6}$/);
			expect(result?.muted).toMatch(/^#[0-9a-fA-F]{6}$/);

			const background = "#111827";
			expect(
				getContrastRatio(result?.primary || "", background),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				getContrastRatio(result?.secondary || "", background),
			).toBeGreaterThanOrEqual(4);
			expect(
				getContrastRatio(result?.accent || "", background),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				getContrastRatio(result?.muted || "", background),
			).toBeGreaterThanOrEqual(3);
		});

		it("should handle image loading errors gracefully", async () => {
			(Jimp.read as Mock).mockRejectedValue(new Error("Failed to load image"));

			const result = await service.extractColorsFromPoster("/poster.jpg");

			expect(result).toBeNull();
			expect(Logger.prototype.error).toHaveBeenCalled();
		});

		it("returns null for a missing poster without decoding the error page", async () => {
			fetchMock.mockResolvedValue(new Response("not found", { status: 404 }));

			await expect(
				service.extractColorsFromPoster("/gone.jpg"),
			).resolves.toBeNull();
			expect(Jimp.read).not.toHaveBeenCalled();
		});

		it("gives up on a download whose body stalls", async () => {
			const timeout = new AbortController();
			const timeoutSpy = vi
				.spyOn(AbortSignal, "timeout")
				.mockReturnValue(timeout.signal);
			fetchMock.mockImplementation(
				async (_url: string, init?: RequestInit) =>
					new Response(
						new ReadableStream({
							start(body) {
								init?.signal?.addEventListener("abort", () =>
									body.error(init.signal?.reason),
								);
							},
						}),
					),
			);

			const result = service.extractColorsFromPoster("/stalled.jpg");
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
			timeout.abort();

			await expect(result).resolves.toBeNull();
			expect(timeoutSpy).toHaveBeenCalledWith(5_000);
		});

		it("fills the palette with the fallback blue when a poster has one usable color", async () => {
			(Jimp.read as Mock).mockResolvedValue({
				resize: vi.fn().mockReturnThis(),
				bitmap: { data: new Uint8ClampedArray(60000).fill(100) },
			});

			await expect(
				service.extractColorsFromPoster("/gray-poster.jpg"),
			).resolves.toEqual({
				primary: "#878787",
				secondary: "#60a5fa",
				accent: "#60a5fa",
				muted: "#60a5fa",
				poster: "/gray-poster.jpg",
			});
		});
	});

	describe("normalizePaletteForDarkUi", () => {
		it("should raise low contrast colors for dark UI backgrounds", () => {
			const result = (service as any).normalizePaletteForDarkUi({
				primary: { r: 40, g: 50, b: 70 },
				secondary: { r: 45, g: 45, b: 45 },
				accent: { r: 60, g: 35, b: 80 },
				muted: { r: 50, g: 55, b: 65 },
			});

			const background = { r: 17, g: 24, b: 39 };
			expect(
				(service as any).getContrastRatio(result.primary, background),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				(service as any).getContrastRatio(result.secondary, background),
			).toBeGreaterThanOrEqual(4);
			expect(
				(service as any).getContrastRatio(result.accent, background),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				(service as any).getContrastRatio(result.muted, background),
			).toBeGreaterThanOrEqual(3);
		});
	});
});
