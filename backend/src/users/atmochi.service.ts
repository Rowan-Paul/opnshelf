import type { DidResolver } from "@atproto/identity";
import { BadGatewayException, Injectable, Logger } from "@nestjs/common";
import { graphemes } from "../common/bluesky-post";
import {
	discardBody,
	fetchPdsRecord,
	readBodyWithLimit,
} from "../common/pds-public-read";
import { createSafeDidResolver } from "../common/safe-did-resolver";
import { safeFetch } from "../common/safe-fetch";
import { nowMs } from "../common/time";
import { BackendEnv } from "../config/env.schema";

const PET_COLLECTION = "dev.arigonzalez.atmochi.pet";
const MAX_NAME_LENGTH = 32;
/** An uncompressed 72×96 sheet is 27 KB; real ones are 1 to 2 KB. */
const MAX_SPRITE_BYTES = 64 * 1024;
const SHEET_WIDTH = 72;
const SHEET_HEIGHT = 96;
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

const FOUND_TTL_MS = 10 * 60_000;
/** Shorter, so a pet hatched just now, or a PDS that recovers, shows up soon. */
const MISSING_TTL_MS = 60_000;
const MAX_CACHED_PETS = 500;

export type AtmochiPet = { name: string; spriteSheet: string | null };

/**
 * Reads a user's Atmochi, a virtual pet from another AT Protocol app
 * (https://atmochi.pet/docs/atmochi.md). Its records are read-only for us.
 */
@Injectable()
export class AtmochiService {
	private readonly logger = new Logger(AtmochiService.name);
	private readonly didResolver: DidResolver;
	private readonly allowHttp: boolean;
	private readonly cache = new Map<
		string,
		{ expiresAt: number; pet: Promise<AtmochiPet | null> }
	>();

	constructor(config: BackendEnv) {
		this.didResolver = createSafeDidResolver(config.PLC_DIRECTORY_URL);
		this.allowHttp = config.NODE_ENV !== "production";
	}

	/** The user's pet, or null when they have none. Throws when the PDS fails. */
	getPet(did: string): Promise<AtmochiPet | null> {
		const cached = this.cache.get(did);
		if (cached && cached.expiresAt > nowMs()) return cached.pet;

		// Cached while in flight, so a busy profile asks the PDS once.
		const entry = { expiresAt: Number.POSITIVE_INFINITY, pet: this.load(did) };
		this.cache.delete(did);
		this.cache.set(did, entry);
		const [oldest] = this.cache.keys();
		if (this.cache.size > MAX_CACHED_PETS && oldest) this.cache.delete(oldest);
		void entry.pet.then(
			(pet) => {
				entry.expiresAt = nowMs() + (pet ? FOUND_TTL_MS : MISSING_TTL_MS);
			},
			() => {
				entry.expiresAt = nowMs() + MISSING_TTL_MS;
			},
		);
		return entry.pet;
	}

	private async load(did: string): Promise<AtmochiPet | null> {
		try {
			const { pds } = await this.didResolver.resolveAtprotoData(did);
			const record = await fetchPdsRecord(pds, did, PET_COLLECTION, "self", {
				allowHttp: this.allowHttp,
			});
			const name = petName(record);
			if (!name) return null;
			return { name, spriteSheet: await this.loadSprite(pds, did, record) };
		} catch (error) {
			this.logger.warn(`Failed to load the Atmochi of ${did}: ${error}`);
			throw new BadGatewayException("Failed to load Atmochi from PDS");
		}
	}

	/** The pet still shows by name when its picture is missing or unusable. */
	private async loadSprite(
		pds: string,
		did: string,
		record: unknown,
	): Promise<string | null> {
		const cid = spriteCid(record);
		if (!cid) return null;
		try {
			const url = new URL("/xrpc/com.atproto.sync.getBlob", pds);
			url.searchParams.set("did", did);
			url.searchParams.set("cid", cid);
			const response = await safeFetch(url, {
				allowHttp: this.allowHttp,
				signal: AbortSignal.timeout(5000),
			});
			if (!response.ok) {
				await discardBody(response);
				throw new Error(`PDS returned ${response.status}`);
			}
			const png = await readBodyWithLimit(response, MAX_SPRITE_BYTES);
			if (!png || !isSpriteSheet(png)) {
				throw new Error("not a 72×96 PNG within the size limit");
			}
			return `data:image/png;base64,${png.toString("base64")}`;
		} catch (error) {
			this.logger.warn(`Failed to load the Atmochi sprite of ${did}: ${error}`);
			return null;
		}
	}
}

/** Players can edit their own records, so nothing in one is trusted. */
function field(value: unknown, key: string): unknown {
	return value && typeof value === "object"
		? (value as Record<string, unknown>)[key]
		: undefined;
}

function petName(record: unknown): string | null {
	const name = field(record, "name");
	if (typeof name !== "string") return null;
	return graphemes(name.trim()).slice(0, MAX_NAME_LENGTH).join("") || null;
}

function spriteCid(record: unknown): string | null {
	const blob = field(field(record, "spriteSheet"), "spriteSheet");
	const cid = field(field(blob, "ref"), "$link");
	return typeof cid === "string" ? cid : null;
}

/** Clients crop fixed frames, so any other size is refused. */
function isSpriteSheet(png: Buffer): boolean {
	return (
		png.length > 24 &&
		png.subarray(0, 8).equals(PNG_SIGNATURE) &&
		png.readUInt32BE(16) === SHEET_WIDTH &&
		png.readUInt32BE(20) === SHEET_HEIGHT
	);
}
