import {
	Injectable,
	type NestInterceptor,
	type ExecutionContext,
	type CallHandler,
} from "@nestjs/common";
import { tap } from "rxjs";
import { BackendEnv } from "../config/env.schema";
import type { AuthenticatedRequest } from "../auth/types";
import { captureProductEvent } from "./capture";

/** Explicit successful HTTP actions; never capture arbitrary bodies or responses. */
@Injectable()
export class ProductAnalyticsInterceptor implements NestInterceptor {
	constructor(private readonly env: BackendEnv) {}
	intercept(context: ExecutionContext, next: CallHandler) {
		const operation = `${context.getClass().name}.${context.getHandler().name}`;
		const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
		return next.handle().pipe(
			tap((result) => {
				if (!request.user?.did) return;
				const capture = (
					event: string,
					properties: Record<string, string | number | boolean> = {},
				) => captureProductEvent(this.env, request.user.did, event, properties);
				const body: Record<string, unknown> = request.body ?? {};
				switch (operation) {
					case "ReleaseNotesController.markRead":
						capture("release_notes_read");
						break;
					case "MoviesController.markWatched":
						capture("watch_saved", { watch_scope: "movie", via: "manual" });
						break;
					case "ShowsController.markWatched":
						capture("watch_saved", { watch_scope: "episode", via: "manual" });
						break;
					case "ShowsController.markSeasonWatched":
					case "ShowsController.markShowWatched":
						// These succeed without saving when nothing has aired.
						if (result?.count > 0)
							capture("watch_saved", {
								watch_scope: operation.endsWith("SeasonWatched")
									? "season"
									: "show",
								via: "manual",
							});
						break;
					case "CheckInsController.start":
						capture("check_in_started", {
							media_type: body.episodeNumber == null ? "movie" : "episode",
							replaced: Boolean(body.replaceId),
						});
						break;
					case "CheckInsController.answerBlueskyPrompt":
						if (result?.saved)
							capture("check_in_bluesky_prompt_answered", {
								accepted: body.post === true,
							});
						break;
					case "CheckInsController.postToBluesky":
						if (result && result.status !== "not_requested")
							capture("check_in_bluesky_post_finished", {
								status: result.status,
							});
						break;
					case "LetterboxdTransferController.upload":
						capture("letterboxd_transfer_uploaded");
						break;
					case "LetterboxdTransferController.confirm":
						capture("letterboxd_transfer_started");
						break;
					case "LetterboxdTransferController.retry":
						capture("letterboxd_transfer_retried");
						break;
					case "ListsController.updateListItemNote":
						capture(
							typeof body.notes === "string" && body.notes.trim()
								? "list_item_note_saved"
								: "list_item_note_removed",
						);
						break;
					case "ListsController.reorderListItems":
						capture("list_reordered");
						break;
					case "UsersController.updateMyProfile":
						if (typeof body.showAtmochiOnProfile === "boolean")
							capture("atmochi_visibility_changed", {
								visible: body.showAtmochiOnProfile,
							});
						break;
					case "NotesController.upsertNote":
						capture("note_saved");
						break;
					case "NotesController.deleteNote":
						capture("note_deleted");
						break;
					case "UsersController.deleteMyAccount":
						capture("account_deletion_requested", {
							delete_pds_data: body.deletePDSData === true,
						});
						break;
					case "NotificationsController.registerDevice":
						capture("notification_device_registered");
						break;
					case "NotificationsController.removeDevice":
						capture("notification_device_removed");
						break;
					case "UsersController.updateMySettings":
						if (
							"reviewsPublicationUri" in body ||
							"reviewsMirrorFormat" in body
						)
							capture("blog_mirror_settings_saved", {
								publication_selected:
									typeof body.reviewsPublicationUri === "string",
								format_changed: "reviewsMirrorFormat" in body,
							});
						break;
					case "PrivacyController.change":
					case "WatchPrivacyController.change":
					case "PrivacyController.listsDefault":
					case "PrivacyController.changeAllLists": {
						const category =
							operation === "WatchPrivacyController.change"
								? "watches"
								: operation === "PrivacyController.change"
									? body.category
									: "lists";
						if (
							typeof category === "string" &&
							["watches", "notes", "library", "lists"].includes(category) &&
							(body.visibility === "public" || body.visibility === "private")
						)
							capture("data_visibility_change_requested", {
								category,
								visibility: body.visibility,
							});
						break;
					}
				}
			}),
		);
	}
}
