import { RetiredSettingsCleanup } from "../privacy/retired-settings-cleanup";
import { ContentPrivacyService } from "../privacy/content-privacy.service";
import { WatchPrivacyService } from "../privacy/watch-privacy.service";
import {
	Injectable,
	Logger,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import { UserDeletionService } from "./user-deletion.service";

const WORKER_POLL_INTERVAL_MS = 2_000;

@Injectable()
export class BackgroundJobWorkerService
	implements OnModuleInit, OnModuleDestroy
{
	private readonly logger = new Logger(BackgroundJobWorkerService.name);
	private timer: NodeJS.Timeout | null = null;
	private isProcessing = false;

	constructor(
		private readonly userDeletionService: UserDeletionService,
		private readonly watchPrivacy: WatchPrivacyService,
		private readonly contentPrivacy: ContentPrivacyService,
		private readonly retiredSettings: RetiredSettingsCleanup,
	) {}

	onModuleInit() {
		this.timer = setInterval(() => {
			void this.tick();
		}, WORKER_POLL_INTERVAL_MS);
	}

	onModuleDestroy() {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	private async tick(): Promise<void> {
		if (this.isProcessing) {
			return;
		}

		this.isProcessing = true;
		try {
			// Recover jobs wedged in "running" by a crash before a terminal state.
			await this.step("reap deletion jobs", () =>
				this.userDeletionService.reapStaleRunningJobs(),
			);
			await this.step("account deletion", () =>
				this.userDeletionService.processNextDeletionJob(),
			);
			await this.step("Watch privacy", () => this.watchPrivacy.tick());
			await this.step("content privacy", () => this.contentPrivacy.tick());
			await this.step("retired Settings", () => this.retiredSettings.tick());
		} finally {
			this.isProcessing = false;
		}
	}

	/** The steps are independent, so a failing one must not skip the rest. */
	private async step(name: string, run: () => Promise<void>): Promise<void> {
		try {
			await run();
		} catch (error) {
			this.logger.error(
				`Background job worker tick failed (${name}): ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
}
