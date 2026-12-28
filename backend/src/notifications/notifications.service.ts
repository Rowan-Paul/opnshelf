import {
	collectionItems,
	notificationEmail,
	watchRecap,
} from "./notification-content";
import type { NotificationCollectionDto } from "./notifications.dto";
import { sendPushNotification } from "./send-push";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import {
	BadRequestException,
	NotFoundException,
	Injectable,
	ServiceUnavailableException,
} from "@nestjs/common";
import {
	captureProductEvent,
	isProductAnalyticsEnabled,
} from "../analytics/capture";
import { BackendEnv } from "../config/env.schema";
import { confirmationCodeEmail } from "../email/email-layout";
import { EmailService } from "../email/email.service";
import { PrismaService } from "../prisma/prisma.service";
import type {
	RegisterPushDeviceDto,
	UpdateNotificationSettingsDto,
} from "./notifications.dto";
import { dbDateFromNow, dbNow } from "../common/time";

const EMAIL_CODE_LIFETIME_MS = 10 * 60_000;
const EMAIL_CODE_MAX_ATTEMPTS = 5;

/** Each preference with its value before a User first saves one. */
const REPORTED_PREFERENCES = [
	["pushNewReleases", false],
	["pushWatchlistReleases", false],
	["pushNewSeasons", false],
	["pushStats", false],
	["pushSyncErrors", true],
	["emailNewReleases", true],
	["emailWatchlistReleases", true],
	["emailNewSeasons", true],
	["emailStats", true],
] as const;

@Injectable()
export class NotificationsService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly email: EmailService,
		private readonly config: BackendEnv,
	) {}

	private get webUrl(): string {
		return this.config.FRONTEND_URL || "https://opnshelf.xyz";
	}

	private ensureSettings(did: string) {
		return this.prisma.notificationSettings.upsert({
			where: { userDid: did },
			create: { userDid: did },
			update: {},
		});
	}

	async getCollection(
		did: string,
		id: string,
	): Promise<NotificationCollectionDto> {
		const collection = await this.prisma.notificationCollection.findFirst({
			where: { id, userDid: did },
		});
		if (!collection)
			throw new NotFoundException("This release collection is unavailable");
		return {
			id: collection.id,
			heading: collection.heading,
			recap: watchRecap(collection.recap),
			periodStart: collection.periodStart,
			periodEnd: collection.periodEnd,
			items: collectionItems(collection.items),
		};
	}

	async getSettings(did: string) {
		const [settings, pushDeviceCount] = await Promise.all([
			this.ensureSettings(did),
			this.prisma.pushDevice.count({ where: { userDid: did } }),
		]);
		return {
			email: settings.email,
			emailVerified: !!settings.emailVerifiedAt,
			pushDeviceCount,
			pushNewReleases: settings.pushNewReleases,
			pushWatchlistReleases: settings.pushWatchlistReleases,
			pushNewSeasons: settings.pushNewSeasons,
			pushStats: settings.pushStats,
			pushSyncErrors: settings.pushSyncErrors,
			emailNewReleases: settings.emailNewReleases,
			emailWatchlistReleases: settings.emailWatchlistReleases,
			emailNewSeasons: settings.emailNewSeasons,
			emailStats: settings.emailStats,
		};
	}

	async updateSettings(did: string, patch: UpdateNotificationSettingsDto) {
		const push = [
			patch.pushNewReleases,
			patch.pushWatchlistReleases,
			patch.pushNewSeasons,
			patch.pushStats,
		];
		// A full set of push choices replaces the opt-in that the first device
		// registration would apply. All-off keeps that opt-in for a later setup.
		const choices =
			push.every((value) => value !== undefined) && push.some(Boolean)
				? { ...patch, pushInitialized: true }
				: patch;
		// Only for the events below, so a failed read must not stop the save.
		const previous = isProductAnalyticsEnabled(this.config)
			? await this.prisma.notificationSettings
					.findUnique({ where: { userDid: did } })
					.catch(() => null)
			: null;
		await this.prisma.notificationSettings.upsert({
			where: { userDid: did },
			create: { userDid: did, ...choices },
			update: { ...choices, nextQueueAt: dbNow() },
		});
		// Clients send whole forms, some twice, so only a real change counts.
		for (const [setting, initial] of REPORTED_PREFERENCES) {
			const enabled = patch[setting];
			if (enabled !== undefined && enabled !== (previous?.[setting] ?? initial))
				captureProductEvent(
					this.config,
					did,
					"notification_preference_changed",
					{ setting, enabled, via: "settings" },
				);
		}
		return this.getSettings(did);
	}

	async requestEmail(did: string, rawEmail: string): Promise<void> {
		const email = rawEmail.trim().toLowerCase();
		const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
		// Send first. A provider outage must not replace a valid pending code.
		await this.email.sendNotification({
			to: email,
			subject: "Confirm your Opnshelf notification email",
			...confirmationCodeEmail({
				code,
				lifetimeMinutes: EMAIL_CODE_LIFETIME_MS / 60_000,
				baseUrl: this.webUrl,
			}),
		});
		await this.prisma.notificationSettings.upsert({
			where: { userDid: did },
			create: {
				userDid: did,
				pendingEmail: email,
				emailCodeHash: this.hashCode(code),
				emailCodeExpiresAt: dbDateFromNow(EMAIL_CODE_LIFETIME_MS),
			},
			update: {
				pendingEmail: email,
				emailCodeHash: this.hashCode(code),
				emailCodeExpiresAt: dbDateFromNow(EMAIL_CODE_LIFETIME_MS),
				emailCodeAttempts: 0,
			},
		});
	}

	async confirmEmail(did: string, code: string) {
		const settings = await this.ensureSettings(did);
		if (
			!settings.pendingEmail ||
			!settings.emailCodeHash ||
			!settings.emailCodeExpiresAt ||
			settings.emailCodeExpiresAt <= dbNow() ||
			settings.emailCodeAttempts >= EMAIL_CODE_MAX_ATTEMPTS
		) {
			throw new BadRequestException("Code expired; request a new one");
		}
		const expected = Buffer.from(settings.emailCodeHash, "hex");
		const actual = Buffer.from(this.hashCode(code), "hex");
		if (!timingSafeEqual(expected, actual)) {
			await this.prisma.notificationSettings.update({
				where: { userDid: did },
				data: { emailCodeAttempts: { increment: 1 } },
			});
			throw new BadRequestException("Invalid code");
		}
		await this.prisma.notificationSettings.update({
			where: { userDid: did },
			data: {
				email: settings.pendingEmail,
				emailVerifiedAt: dbNow(),
				emailIsCustom: true,
				pendingEmail: null,
				emailCodeHash: null,
				emailCodeExpiresAt: null,
				emailCodeAttempts: 0,
				nextQueueAt: dbNow(),
			},
		});
		return this.getSettings(did);
	}

	async registerPushDevice(did: string, device: RegisterPushDeviceDto) {
		const previous = await this.prisma.pushDevice.findUnique({
			where: { token: device.token },
			select: { userDid: true },
		});
		await this.prisma.pushDevice.upsert({
			where: { token: device.token },
			create: { ...device, userDid: did },
			update: { userDid: did, platform: device.platform },
		});
		// Granting OS permission opts the account into push categories once. A
		// later token refresh must not override any switches the user turned off.
		const settings = await this.ensureSettings(did);
		if (!settings.pushInitialized) {
			await this.prisma.notificationSettings.update({
				where: { userDid: did },
				data: {
					pushNewReleases: true,
					pushWatchlistReleases: true,
					pushNewSeasons: true,
					pushStats: true,
					pushInitialized: true,
					nextQueueAt: dbNow(),
				},
			});
		} else if (previous?.userDid !== did) {
			await this.prisma.notificationSettings.update({
				where: { userDid: did },
				data: { nextQueueAt: dbNow() },
			});
		}
		return this.getSettings(did);
	}

	async removePushDevice(did: string, token: string) {
		await this.prisma.pushDevice.deleteMany({ where: { userDid: did, token } });
		return this.getSettings(did);
	}

	async sendTest(did: string, channel: "push" | "email"): Promise<void> {
		const title = "Opnshelf test notification";
		const body =
			"Your notifications are working. This is a test you requested from Settings.";
		if (channel === "email") {
			const settings = await this.ensureSettings(did);
			if (!settings.email || !settings.emailVerifiedAt)
				throw new BadRequestException("Confirm your notification email first");
			try {
				await this.email.sendNotification({
					to: settings.email,
					subject: title,
					...notificationEmail({
						title,
						body,
						url: "/",
						baseUrl: this.webUrl,
					}),
				});
			} catch {
				throw new ServiceUnavailableException(
					"Could not send the test email. Try again later.",
				);
			}
			return;
		}
		const devices = await this.prisma.pushDevice.findMany({
			where: { userDid: did },
		});
		if (!devices.length)
			throw new BadRequestException(
				"Enable mobile notifications on a device first",
			);
		const results = await Promise.allSettled(
			devices.map(({ token }) =>
				sendPushNotification(this.prisma, token, {
					title,
					body,
					url: "/settings/notifications",
				}),
			),
		);
		if (
			results.some((result) => result.status === "rejected" || !result.value)
		) {
			throw new ServiceUnavailableException(
				"One or more devices could not receive the test. Reconnect mobile notifications and try again.",
			);
		}
	}

	private hashCode(code: string): string {
		return createHash("sha256").update(code).digest("hex");
	}
}
