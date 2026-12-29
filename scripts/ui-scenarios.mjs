// Loopback-only API fixtures. Never proxy requests to a real backend or PDS.
import { reviewGroup, reviewItems, reviewMatches } from "./ui-scenario-review-items.mjs";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import {
	root,
	owner,
	claim,
	release,
	processIdentity,
	recordRoutesWhenReady,
} from "./dev-session.mjs";
// The real catalogue: Node strips its types.
import { ACHIEVEMENTS } from "../backend/src/achievements/catalogue.ts";

const spec = JSON.parse(readFileSync(join(root, "backend/openapi.json")));
const routes = Object.entries(spec.paths).map(([path, operations]) => ({
	segments: path.split("/"),
	operations,
}));
export const scenarios = [
	"achievements",
	"atmochi",
 "social-bundles",
	"normal",
 "watch-completion",
	"watching-check-in",
	"native-tabs-guest",
	"native-tabs-verify",
	"native-tabs-avatar",
	"failed-settings",
 "privacy-unsupported",
 "privacy-unavailable",
	"delayed-auth",
	"sheet-overlap",
	"migration-running",
	"conflict",
	"compact",
	"large-text",
	"trakt-sync-catch-up",
	"trakt-sync-import",
	"trakt-sync-error",
	"trakt-sync-attention",
	"trakt-sync-lists",
	"needs-attention",
 "issue-fixes",
 "trakt-sync-recovery",
];
export function sampleSchema(name) {
	return sample(spec.components.schemas[name]);
}

function sample(schema, seen = new Set()) {
	if (!schema) return {};
	if (schema.$ref) {
		const name = schema.$ref.split("/").at(-1);
		if (seen.has(name)) return null;
		return sample(spec.components.schemas[name], new Set([...seen, name]));
	}
	if (schema.enum) return schema.enum[0];
	if (schema.nullable) return null;
	if (schema.allOf)
		return Object.assign({}, ...schema.allOf.map((s) => sample(s, seen)));
	if (schema.type === "array") return [];
	if (schema.type === "boolean") return false;
	if (schema.type === "number" || schema.type === "integer") return 0;
	if (schema.type === "string") return "";
	return Object.fromEntries(
		Object.entries(schema.properties || {})
			.filter(([key]) => schema.required?.includes(key))
			.map(([key, value]) => [key, sample(value, seen)]),
	);
}
function achievementFixture(own, watchesPublic = true) {
	const values = { movies: 512, episodes: 2184, seasons: 47, streak: 23, reviews: 8, ratings: 1042 };
	return ACHIEVEMENTS.map(({ key, name, description, fromWatches, requirement, summary, tiers }) => ({
		key, name, description, public: watchesPublic || !fromWatches, ...(own && { value: values[key] }),
		tiers: tiers.map((tier, index) => {
			const threshold = tier.threshold.toLocaleString("en-US");
			const unlocked = values[key] >= tier.threshold;
			return { ...tier, requirement: requirement(threshold), summary: summary(threshold), unlocked, unlockedAt: unlocked && index > 1 ? "2026-12-09T20:00:00.000Z" : null };
		}),
	}));
}
// A made-up pet on a 72×96 sheet, laid out like the ones from atmochi.pet.
const ATMOCHI_SHEET =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABgCAMAAACJzMQuAAAACVBMVEUAAAC5o+M6L1VtCl29AAAAAXRSTlMAQObYZgAAAHJJREFUeNrtlbsOwCAUQin//9F9RJvWzStLm8PgAJHEQY6E0K+1NaX8Man772TFfyaz/hX4Pup+tij2NIq+ViTZLn3O4x6Dh+AaXDsDd7YMF+b8ZBHjD9fgGkJwbXGPGmPqfryI8YdrcA0huMZCUgTXtAPFzwihVqfz+gAAAABJRU5ErkJggg==";
const scenariosWithCompletedOnboarding = [
	"achievements",
	"atmochi",
	"watching-check-in",
	"watch-completion",
	"social-bundles",
	"issue-fixes",
	"trakt-sync-error",
	"trakt-sync-attention",
	"needs-attention",
	"privacy-unsupported",
	"privacy-unavailable",
];

export function createScenarioServer(
 initial = "normal",
 { webOrigin = "http://127.0.0.1:3390", apiOrigin = "http://127.0.0.1:3391", respond } = {},
) {
	if (!scenarios.includes(initial)) throw new Error("Unknown UI scenario");
	const watchedEpisodes = new Set([1]);
	let activeCheckIn;
	let announcements = 0;
	const fixtureMovieWatches = [];
 let bingersStatus = "disconnected", bingersIgnored = false;
 let bingersSettings = {direction: "inbound", watches: true, ratings: true, historyScope: "all", publicationConsent: false};
	let scenario = initial,
		authorized = !["sheet-overlap", "delayed-auth"].includes(initial),
		completed = scenariosWithCompletedOnboarding.includes(initial),
 fixtureSyncState = "idle",
 fixtureIssue = true,
 fixtureIgnored = false;
 const createReviewQueue = () => scenario === "needs-attention" ? reviewItems().map((issue) => ({ id: issue.id, ignored: false, resolved: false, issue })) : Array.from({ length: scenario === "trakt-sync-import" ? 44 : 3 }, (_, index) => ({ id: `episode-${index + 1}`, ignored: false, resolved: false, episode: index + 1 }));
 let reviewQueue = createReviewQueue();
 const hasReviewQueue = () => ["trakt-sync-attention", "trakt-sync-import", "needs-attention"].includes(scenario);
	const settings = {
		...sampleSchema("UserSettingsDto"),
		timezone: "Europe/Amsterdam",
		watchCountry: "NL",
		streamingServiceIds: [8],
		welcomeTourWebVersion: 999,
		welcomeTourMobileVersion: 999,
		blueskyCheckInPosts: null,
		...(scenario === "watching-check-in" && { blueskyCrossPostEnabled: false }),
	};
	let pendingNotificationEmail = null;
	const notificationSettings = {
		...sampleSchema("NotificationSettingsDto"),
		email: "fixture@example.com",
		emailVerified: true,
		pushDeviceCount: 0,
		pushSyncErrors: true,
	};
	const user = {
		...sampleSchema("UserDto"),
		did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
		handle: "synthetic.test",
		displayName: "Local scenario",
		emailVerifiedAt: "2026-01-01T00:00:00.000Z",
		needsEmailVerification: false,
	};
	return createServer(async (req, res) => {
		const url = new URL(req.url, "http://127.0.0.1:3391");
		const requestedPath = url.pathname;
		// Clients call /integrations/{id}; the fixtures answer on the older paths.
		url.pathname = url.pathname.replace(
			/^\/integrations\/(trakt|bingers)(?=\/|$)/,
			"/$1-sync",
		);
		const origin = req.headers.origin;
		if (
			origin &&
			origin !== webOrigin &&
			origin !== "http://127.0.0.1:3391"
		) {
			res.writeHead(403).end();
			return;
		}
		res.setHeader(
			"Access-Control-Allow-Origin",
			origin || webOrigin,
		);
		res.setHeader("Access-Control-Allow-Credentials", "true");
		res.setHeader(
			"Access-Control-Allow-Headers",
			"content-type, authorization, x-opnshelf-device, x-opnshelf-device-name, x-opnshelf-device-platform",
		);
		res.setHeader(
			"Access-Control-Allow-Methods",
			"GET, POST, PATCH, DELETE, OPTIONS",
		);
		res.setHeader("Cache-Control", "no-store");
		const json = (value, status = 200) => {
			res
				.writeHead(status, { "content-type": "application/json" })
				.end(JSON.stringify(value));
		};
		if (req.method === "OPTIONS") {
			res.writeHead(204).end();
			return;
		}
		if (respond?.({ req, res, url, json })) return;
		let body = {};
		if (req.method !== "GET") {
			try {
				const chunks = [];
				let size = 0;
				for await (const chunk of req) {
					size += chunk.length;
					if (size > 65536) throw new Error();
					chunks.push(chunk);
				}
				body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
			} catch {
				json({ message: "Invalid fixture request" }, 400);
				return;
			}
		}
		if (url.pathname === "/__scenario" && req.method === "POST") {
			if (!scenarios.includes(body.scenario)) {
				json({ message: "Unknown scenario" }, 400);
				return;
			}
			scenario = body.scenario;
			activeCheckIn = undefined;
			announcements = 0;
			fixtureMovieWatches.length = 0;
 bingersStatus = "disconnected"; bingersIgnored = false;
 bingersSettings = {direction: "inbound", watches: true, ratings: true, historyScope: "all", publicationConsent: false};
 watchedEpisodes.clear(); watchedEpisodes.add(1);
 fixtureSyncState = "idle";
 fixtureIssue = true;
 reviewQueue = createReviewQueue();
 fixtureIgnored = false;
			authorized = !["sheet-overlap", "delayed-auth"].includes(scenario);
			completed = scenariosWithCompletedOnboarding.includes(scenario);
			json({ scenario });
			return;
		}
		if (url.pathname === "/__scenario") {
			res
				.writeHead(200, { "content-type": "text/html" })
				.end(
					`<!doctype html><meta name="viewport" content="width=device-width"><title>Opnshelf local scenarios</title><h1>Local verification scenarios</h1><p>API fixtures only; no real accounts or records. Current: ${scenario}</p><select id="scenario">${scenarios.map((s) => `<option${s === scenario ? " selected" : ""}>${s}</option>`).join("")}</select><button onclick="fetch('/__scenario',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({scenario:document.querySelector('select').value})}).then(()=>location.reload())">Reset scenario</button><p><a href="http://127.0.0.1:3390/onboarding">Web onboarding</a> · <a href="http://127.0.0.1:3390/settings/privacy">Web Privacy</a> · <a href="opnshelf://auth/complete?session=fixture-only">Mobile fixture sign-in</a></p><p>Reload the app after changing scenarios. Compact and large-text require device display/font settings. Never use the fixture sign-in with a real API.</p>`,
				);
			return;
		}
		if (url.pathname === "/__authorize") {
			const mobile = url.searchParams.get("platform") === "mobile";
			const delay = scenario === "delayed-auth" ? 4500 : 0;
			const destination = mobile
				? "opnshelf://auth/complete?session=fixture-only"
				: "http://127.0.0.1:3390/settings/privacy";
			res
				.writeHead(200, { "content-type": "text/html" })
				.end(
					`<!doctype html><meta name="viewport" content="width=device-width"><title>Fixture authorization</title><h1>Synthetic authorization</h1><p>This tests presentation and callbacks, not real OAuth.</p><button onclick="fetch('/__grant',{method:'POST'}).then(()=>setTimeout(()=>location.href=${JSON.stringify(destination)},${delay}))">Allow fixture access</button><button onclick="location.href=${JSON.stringify(mobile ? "opnshelf://auth/complete?error=access_denied" : "http://127.0.0.1:3390/settings/privacy?privacyAuthorization=declined")}">Decline</button>`,
				);
			return;
		}
		if (url.pathname === "/__grant") {
			authorized = true;
			json({});
			return;
		}
		if (url.pathname === "/auth/login") {
			res
				.writeHead(302, {
					location: `/__authorize?platform=${url.searchParams.get("platform") || "web"}`,
				})
				.end();
			return;
		}
		if (url.pathname === "/users/me/account-deletion") {
			json(null);
			return;
		}
		if (url.pathname === "/__avatar") {
			res.writeHead(200, { "content-type": "image/png" }).end(
				readFileSync(join(root, "apps/mobile/assets/images/icon.png")),
			);
			return;
		}
		if (url.pathname === "/auth/me") {
			if (scenario === "native-tabs-guest") {
				json({ message: "Synthetic signed-out session" }, 401);
				return;
			}
			if (scenario === "native-tabs-verify") {
				json({ ...user, needsEmailVerification: true, needsOnboarding: true });
				return;
			}
			if (scenario === "native-tabs-avatar") {
				json({ ...user, avatar: "http://127.0.0.1:3391/__avatar", needsOnboarding: false, onboardingCompletedAt: "2026-01-01T00:00:00.000Z" });
				return;
			}
			json({
				...user,
				needsOnboarding: !completed,
				onboardingCompletedAt: completed ? "2026-01-01T00:00:00.000Z" : null,
			});
			return;
		}
		if (url.pathname === "/auth/mobile/challenge") {
			json({
				codeVerifier: "fixture-only-verifier",
				codeChallenge: "fixture-only-challenge",
			});
			return;
		}
		if (url.pathname === "/auth/mobile/exchange") {
			json({ sessionId: "fixture-only" });
			return;
		}
		if (url.pathname === "/users/me/onboarding/reset" && req.method === "POST") {
			completed = false;
			res.writeHead(204).end();
			return;
		}
		if (url.pathname === "/users/me/onboarding/complete") {
			completed = true;
			json({
				...user,
				needsOnboarding: false,
				onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
			});
			return;
		}
		if (url.pathname === "/users/me/settings") {
			if (scenario === "failed-settings") {
				json({ statusCode: 503, message: "Fixture settings unavailable" }, 503);
				return;
			}
			if (req.method === "PATCH") Object.assign(settings, body);
			json(settings);
			return;
		}
		if (url.pathname === "/__grant-bluesky") {
			settings.blueskyCrossPostEnabled = true;
			res.writeHead(302, { location: url.searchParams.has("mobile") ? "opnshelf://auth/complete?session=fixture-only" : `${webOrigin}/auth/complete?permission=connections` }).end();
			return;
		}
		if (url.pathname === "/auth/permissions" && scenario === "watching-check-in" && body.integration === "bluesky") {
			settings.blueskyCrossPostEnabled = false;
			json({ authorizationUrl: `http://${req.headers.host}/__grant-bluesky${body.platform ? "?mobile" : ""}` });
			return;
		}
		if (url.pathname === "/auth/permissions") {
			json({
				authorizationUrl: `http://127.0.0.1:3391/__authorize?platform=${body.platform || "web"}`,
			});
			return;
		}
		if (url.pathname === "/users/me/privacy") {
			const migration =
				scenario === "migration-running"
					? {
							id: "fixture-migration",
							target: "private",
							status: "running",
							copied: 3,
							total: 10,
							error: null,
						}
					: null;
			json({
				availability: scenario === "privacy-unsupported" ? "unsupported" : scenario === "privacy-unavailable" ? "unavailable" : "available",
				authorized,
				listsDefaultVisibility: "public",
				alphaDetails: "Local scenario only",
				scopes: ["watches", "library", "notes", "lists"].map((category) => ({
					category,
					listRkey: category === "lists" ? "fixture-list" : null,
					label: {
						watches: "Shelf",
						library: "Library",
						notes: "Notes",
						lists: "Fixture List",
					}[category],
					visibility: "public",
					migration: category === "lists" ? migration : null,
				})),
			});
			return;
		}
		if (url.pathname.startsWith("/users/me/privacy/")) {
			if (scenario === "conflict") {
				json(
					{
						statusCode: 409,
						error: "Conflict",
						message: "Another Watch operation is in progress. Try again.",
					},
					409,
				);
				return;
			}
			if (
				url.pathname.endsWith("/change-all") ||
				url.pathname.endsWith("/change")
			)
				scenario = "migration-running";
			json({});
			return;
		}
		if (url.pathname === "/notifications/settings") {
			if (req.method === "PATCH") {
				for (const key of Object.keys(spec.components.schemas.UpdateNotificationSettingsDto.properties)) {
					if (typeof body[key] === "boolean") notificationSettings[key] = body[key];
				}
			}
			json(notificationSettings);
			return;
		}
		if (url.pathname === "/notifications/email/request") {
			pendingNotificationEmail = body.email;
			json({});
			return;
		}
		if (url.pathname === "/notifications/email/confirm") {
			// No mail leaves the fixture: any code but 000000 is accepted.
			if (!pendingNotificationEmail || body.code === "000000") {
				json({ statusCode: 400, error: "Bad Request", message: "Invalid code" }, 400);
				return;
			}
			notificationSettings.email = pendingNotificationEmail;
			notificationSettings.emailVerified = true;
			pendingNotificationEmail = null;
			json(notificationSettings);
			return;
		}

		if (url.pathname === "/bingers-sync/callback") {
			const path =
				url.searchParams.get("returnTo") === "onboarding"
					? "onboarding"
					: "integrations/bingers";
			const target =
				url.searchParams.get("platform") === "mobile"
					? `opnshelf://${path}`
					: `${webOrigin}/${path}`;
			res.writeHead(302, {
				Location: `${target}?provider=bingers&connection=connected`,
			});
			res.end();
			return;
		}
		if (
			[
				"/bingers-sync",
				"/bingers-sync/connect",
				"/bingers-sync/action",
				"/bingers-sync/issues",
				"/bingers-sync/issues/aggregate",
			].includes(url.pathname)
		) {
			const status = () => ({
				...sampleSchema("SyncStatusDto"),
				...bingersSettings,
				configured: true,
				status: bingersStatus,
				username: bingersStatus === "disconnected" ? undefined : "fixture",
				syncState: "idle",
				needsAttention: bingersStatus === "active" && !bingersIgnored ? 1 : 0,
				ignored: bingersIgnored ? 1 : 0,
				remaining: 0,
			});
			if (url.pathname === "/bingers-sync/connect" && req.method === "POST") {
				bingersStatus = "paused";
				const params = new URLSearchParams({
					platform: body.platform ?? "web",
					returnTo: body.returnTo ?? "",
				});
				const returnPath = body.returnTo === "onboarding" ? "onboarding" : "integrations/bingers";
				json({
					url: `${apiOrigin}/bingers-sync/callback?${params}`,
					returnUrl: body.platform === "mobile" ? `opnshelf://${returnPath}` : `${webOrigin}/${returnPath}`,
				});
				return;
			}
			if (url.pathname === "/bingers-sync" && req.method === "PATCH") {
				if (body.direction !== "inbound") {
					json({ message: "Incoming only" }, 400);
					return;
				}
				bingersSettings = { ...bingersSettings, ...body };
				bingersStatus = "active";
			}
			if (url.pathname === "/bingers-sync/action")
				bingersStatus =
					body.action === "disconnect"
						? "disconnected"
						: body.action === "pause"
							? "paused"
							: "active";
			if (url.pathname === "/bingers-sync/issues/aggregate") {
				if (body.action === "ignore") bingersIgnored = true;
				if (body.action === "undo") bingersIgnored = false;
				json(status());
				return;
			}
			if (url.pathname === "/bingers-sync/issues") {
				const visible =
					bingersStatus === "active" &&
					(url.searchParams.get("view") === "ignored"
						? bingersIgnored
						: !bingersIgnored);
				json({
					page: 1,
					pageSize: 20,
					total: visible ? 1 : 0,
					totalPages: 1,
					items: visible
						? [
								{
									id: "aggregate",
									kind: "watch",
									recovery: "retry",
									remoteState: "present",
									ignored: bingersIgnored,
									issue:
										"Bingers does not expose individual dates for this Watch history. No Watches were invented or replaced.",
									remote: {
										key: "watch:movie:fixture",
										kind: "watch",
										mediaType: "movie",
										mediaId: "1",
										season: 0,
										episode: 0,
										title: "Fixture film",
										displayValue: "2026-10-01T21:00:00Z",
									},
									candidates: [],
								},
							]
						: [],
				});
				return;
			}
			json(status());
			return;
		}
		if (url.pathname === "/trakt-sync/action" && req.method === "POST") {
			fixtureSyncState = "running";
			json({}); return;
		}
		if (
			hasReviewQueue() &&
			url.pathname === "/trakt-sync/issues"
		) {
			const inView = reviewQueue.filter(
				(item) =>
					!item.resolved &&
					item.ignored === (url.searchParams.get("view") === "ignored"),
			);
			const groupOf = (item) => (item.issue ? reviewGroup(item.issue) : "other");
			const group = url.searchParams.get("group");
			const items = inView.filter((item) => !group || groupOf(item) === group);
			const anchor = items.findIndex(
				(item) => item.id === url.searchParams.get("itemId"),
			);
			const pageSize = Math.max(
				1,
				Number(url.searchParams.get("pageSize")) || 20,
			);
			const totalPages = Math.ceil(items.length / pageSize);
			const page = Math.max(
				1,
				anchor >= 0
					? Math.floor(anchor / pageSize) + 1
					: Math.min(Number(url.searchParams.get("page")) || 1, totalPages),
			);
			const record = (episode, key, date) => ({
				key,
				kind: "watch",
				mediaType: "episode",
				mediaId: "110492",
				title: "Peacemaker",
				season: 2,
				episode,
				displayValue: date,
			});
			json({
				page,
				pageSize,
				total: items.length,
				totalPages,
				hasPreviousPage: page > 1,
				hasNextPage: page < totalPages,
				groups: Object.fromEntries(
					["watchDates", "ratings", "lists", "other"].map((name) => [
						name,
						inView.filter((item) => groupOf(item) === name).length,
					]),
				),
				...(["watchDates", "ratings"].includes(group) && {
					selection: items.map((item) => item.id).join(),
				}),
				items: items
					.slice((page - 1) * pageSize, page * pageSize)
					.map((item) => item.issue ? { ...item.issue, ignored: item.ignored } : ({
						id: item.id,
						kind: "watch",
						ignored: item.ignored,
						recovery: "retry",
						issue: "Confirm whether these Watches are the same viewing.",
						trakt: record(item.episode, item.id, "2026-10-18T19:55:00Z"),
						remote: record(item.episode, item.id, "2026-10-18T19:55:00Z"),
						candidates: [
							record(item.episode, `local-${item.id}`, "2026-10-18T19:53:00Z"),
						],
					})),
			});
			return;
		}
		if (
			hasReviewQueue() &&
			/^\/trakt-sync\/issues\/[^/]+\/matches$/.test(url.pathname)
		) {
			json(reviewMatches());
			return;
		}
		if (
			hasReviewQueue() &&
			url.pathname.startsWith("/trakt-sync/issues/") &&
			req.method === "POST"
		) {
			const item = reviewQueue.find(
				(item) => item.id === url.pathname.split("/").at(-1),
			);
			if (!item) {
				json({ message: "Unknown fixture item" }, 404);
				return;
			}
			const covered = reviewQueue.filter((other) =>
				(body.applyToAll || body.allRatings) && !other.resolved
					? ["ignore", "undo"].includes(body.action) ||
						(other.issue && item.issue && !other.ignored &&
							reviewGroup(other.issue) === reviewGroup(item.issue))
					: other === item,
			);
			for (const other of covered) {
				if (body.action === "ignore") other.ignored = true;
				else if (body.action === "undo") other.ignored = false;
				else other.resolved = true;
			}
			json({});
			return;
		}
		if (url.pathname === "/trakt-sync/issues" && scenario === "trakt-sync-recovery") {
			const visible = fixtureIssue && fixtureIgnored === (url.searchParams.get("view") === "ignored");
			json({ page: 1, pageSize: 20, total: visible ? 1 : 0, totalPages: 1, items: visible ? [{ id: "uncertain", kind: "list", recovery: "verify", traktState: "unknown", ignored: fixtureIgnored, issue: "The outcome of creating this Trakt List is unknown.", opnshelf: { key: "list:fixture", kind: "list", title: "Weekend films", displayValue: "2 items", mediaType: "list", mediaId: null, season: 0, episode: 0 }, candidates: [] }] : [] }); return;
		}
		if (url.pathname === "/trakt-sync/issues/uncertain" && req.method === "POST" && scenario === "trakt-sync-recovery") {
			if (body.action === "ignore") fixtureIgnored = true;
 else if (body.action === "undo") fixtureIgnored = false;
 else fixtureIssue = false;
 json({}); return;
		}
		if (scenario === "issue-fixes" && url.pathname === "/watch-picker") {
   const minutes = Number(url.searchParams.get("minutes"));
   json({ genres: ["Drama", "Comedy"], items: minutes < 45 ? [] : [
    { id: "fixture-film", mediaType: "movie", mediaId: "1", title: "A night at the cinema", posterPath: "/q6y0Go1tsGEsmtFryDOJo3dEmqu.jpg", minutes: 90, estimated: false, episodes: [], services: [] },
    { id: "fixture-show", mediaType: "show", mediaId: "1399", title: "Local fixture show", posterPath: "/q6y0Go1tsGEsmtFryDOJo3dEmqu.jpg", minutes: 60, estimated: false, episodes: [1, 2].map(episodeNumber => ({ serviceIds: [8], seasonNumber: 1, episodeNumber, name: `Episode ${episodeNumber}` })), services: [] },
   ].filter(item => item.minutes <= minutes && (!url.searchParams.get("type") || url.searchParams.get("type") === "both" || item.mediaType === url.searchParams.get("type"))) }); return;
  }
  if (scenario === "issue-fixes" && /^\/shows\/user\/[^/]+\/up-next$/.test(url.pathname)) {
   json({ page: 1, pageSize: 20, total: 6, totalPages: 1, hasNextPage: false, hasPreviousPage: false, items: Array.from({ length: 6 }, (_, index) => ({ showId: String(1399 + index), totalEpisodes: 20, episodesWatched: 5, latestWatchedDate: "2026-10-15T12:00:00.000Z", lastWatched: { seasonNumber: 1, episodeNumber: 5 }, nextEpisode: { seasonNumber: 1, episodeNumber: 6, name: `The next chapter ${index + 1}`, airDate: "2026-01-01", overview: "The story continues with a new discovery and an unexpected visitor." }, show: { showId: String(1399 + index), title: `Local fixture show ${index + 1}`, posterPath: "/q6y0Go1tsGEsmtFryDOJo3dEmqu.jpg", backdropPath: "/q6y0Go1tsGEsmtFryDOJo3dEmqu.jpg", overview: "A synthetic show for layout verification." } })) }); return;
  }
  if (url.pathname === "/trakt-sync") {
			json(
				["trakt-sync-catch-up", "trakt-sync-import", "trakt-sync-error", "trakt-sync-attention", "trakt-sync-lists", "trakt-sync-recovery", "needs-attention", "issue-fixes"].includes(scenario)
					? {
							...sampleSchema("SyncStatusDto"),
							configured: true,
							status: scenario === "trakt-sync-error" ? "preparing" : scenario === "trakt-sync-lists" ? "paused" : "active",
							lastError: scenario === "trakt-sync-error" ? "Trakt could not finish the request. Your data is retained; sync will retry." : undefined,
							username: "fixture",
 syncState: scenario === "trakt-sync-import" ? "running" : fixtureSyncState,
 lastSuccessAt: scenario === "trakt-sync-import" ? "2026-12-20T17:57:20.000Z" : undefined,
 publicationConsent: true,
 listPublicationConsent: true,
 needsAttention: hasReviewQueue()
 ? reviewQueue.filter((item) => !item.resolved && !item.ignored).length
 : scenario === "trakt-sync-recovery" && fixtureIssue && !fixtureIgnored ? 1 : 0,
 ignored: hasReviewQueue()
 ? reviewQueue.filter((item) => !item.resolved && item.ignored).length
 : scenario === "trakt-sync-recovery" && fixtureIssue && fixtureIgnored ? 1 : 0,
							direction: ["trakt-sync-import", "needs-attention"].includes(scenario) ? "both" : "inbound",
							watches: true,
							ratings: true,
							lists: ["trakt-sync-lists", "issue-fixes"].includes(scenario),
							watchlist: ["trakt-sync-lists", "issue-fixes"].includes(scenario),
       favorites: scenario === "issue-fixes",
       notes: scenario === "issue-fixes",
       library: scenario === "issue-fixes",
       reviews: scenario === "issue-fixes",
							historyScope: "all",
							remaining: scenario === "trakt-sync-import" ? 2287 : scenario === "trakt-sync-catch-up" ? 15 : 0,
							progress: scenario === "trakt-sync-import" ? 68 : 40,
						}
					: { configured: false, connected: false },
			);
			return;
		}
		if (url.pathname === "/discover/onboarding") {
			json({
				items: [
					{
						id: 1,
						media_type: "movie",
						title: "A deliberately long fixture title for layout checks",
						popularity: 1,
						vote_average: 8,
						vote_count: 1,
						release_date: "2026-01-01",
						poster_path: null,
					},
				],
			});
			return;
		}
		if (scenario === "watching-check-in") {
			const logCheckIn = () => {
				if (!activeCheckIn) return;
				if (activeCheckIn.episodeNumber === null) {
					fixtureMovieWatches.push({
						id: `watch-${activeCheckIn.rkey}`,
						rkey: activeCheckIn.rkey,
						movieId: activeCheckIn.mediaId,
						// Like the backend: dated at completion, not at the start.
						watchedDate: new Date().toISOString(),
					});
				}
				activeCheckIn = undefined;
			};
			if (url.pathname === "/check-ins" && req.method === "POST") {
				if (activeCheckIn && activeCheckIn.rkey !== body.replaceId) {
					json({ message: "Your check-in has changed" }, 409);
					return;
				}
				const { mediaId, seasonNumber = null, episodeNumber = null } = body;
				activeCheckIn = {
					rkey: crypto.randomUUID(),
					userDid: user.did,
					handle: user.handle,
					mediaId,
					seasonNumber,
					episodeNumber,
					title: episodeNumber === null ? `Fixture film ${mediaId}` : `Episode ${episodeNumber}`,
					startedAt: new Date().toISOString(),
					endsAt: new Date(Date.now() + (episodeNumber === null ? 104 : 30) * 60_000).toISOString(),
					finishing: false,
				};
				const { blueskyCheckInPosts } = settings;
				json({ ...activeCheckIn, blueskyPosting: blueskyCheckInPosts === null ? (settings.blueskyCrossPostEnabled ? "ask" : "connect") : blueskyCheckInPosts ? "always" : "never" }, 201);
				return;
			}
			if (url.pathname.startsWith("/check-ins")) {
				const rkey = url.pathname.split("/")[2];
				if (url.pathname.endsWith("/bluesky-prompt")) {
					settings.blueskyCheckInPosts = body.post;
					json({ saved: true }, 201);
					return;
				}
				if (url.pathname.endsWith("/bluesky-post")) {
					json({ status: "posted", uri: `at://${user.did}/app.bsky.feed.post/${rkey}`, url: "https://bsky.app/" }, 201);
					return;
				}
				if (activeCheckIn && rkey === activeCheckIn.rkey) {
					if (req.method === "DELETE") activeCheckIn = undefined;
					if (url.pathname.endsWith("/finish")) logCheckIn();
				}
				json({ items: activeCheckIn ? [activeCheckIn] : [] });
				return;
			}
			const historyMovieId = /^\/movies\/user\/[^/]+\/movie\/([^/]+)\/history$/.exec(url.pathname)?.[1];
			if (historyMovieId) {
				json(fixtureMovieWatches.filter(({ movieId }) => movieId === historyMovieId));
				return;
			}
			if (url.pathname.endsWith("/watch-counts")) {
				const counts = new Map();
				for (const { movieId } of fixtureMovieWatches) counts.set(movieId, (counts.get(movieId) ?? 0) + 1);
				json([...counts].map(([movieId, watchCount]) => ({ movieId, watchCount })));
				return;
			}
		}
    if (scenario === "watch-completion") {
      if (url.pathname === "/shows/progress") {
        const count = watchedEpisodes.size;
        const scope = { episodesWatched: count, episodesTotal: 2, remainingEpisodes: 2 - count, percentage: count * 50, state: count === 2 ? "complete" : "partial" };
        json({ items: [{ showId: "1399", hasWatches: count > 0, ...scope, seasons: [{ seasonNumber: 1, ...scope }] }] }); return;
      }
      if (url.pathname === "/shows/watched" && req.method === "POST") {
        watchedEpisodes.add(body.episodeNumber); json({}); return;
      }
      if (["/shows/season/watched", "/shows/show/watched"].includes(url.pathname) && req.method === "POST") {
        watchedEpisodes.add(1); watchedEpisodes.add(2); json({ count: 2, requested: 2 }); return;
      }
      if (url.pathname.endsWith("/show/1399/history")) {
        json([...watchedEpisodes].map(episodeNumber => ({ id: `watch-${episodeNumber}`, rkey: `watch-${episodeNumber}`, seasonNumber: 1, episodeNumber, watchedDate: "2026-01-01T12:00:00.000Z" }))); return;
      }
    }
		if (url.pathname === "/shows/tmdb/1399") {
			json({ ...sampleSchema("TMDBShowDetailDto"), id: 1399, name: "Local fixture show", overview: "A synthetic show for checking season navigation.", first_air_date: "2020-01-01", number_of_episodes: 2, number_of_seasons: 1, seasons: [{ id: 1, season_number: 1, name: "Season 1", episode_count: 2 }], credits: { cast: [], crew: [], cast_total: 0, crew_total: 0 } }); return;
		}
		if (/^\/movies\/tmdb\/[12]$/.test(url.pathname)) {
			const id = Number(url.pathname.split("/").at(-1));
			json({ ...sampleSchema("TMDBMovieDetailDto"), id, title: `Fixture film ${id}`, overview: "A synthetic film for checking the movie page.", release_date: "2020-01-01", runtime: 104, vote_average: 7.2, vote_count: 1200, poster_path: "/q6y0Go1tsGEsmtFryDOJo3dEmqu.jpg", genres: [{ id: 18, name: "Drama" }], credits: { cast: [{ id: 1, name: "Fixture Actor", character: "Lead", order: 0 }], crew: [{ id: 2, name: "Fixture Director", job: "Director", department: "Directing" }], cast_total: 1, crew_total: 1 } }); return;
		}
		if (url.pathname === "/shows/tmdb/1399/season/1") {
			json({ ...sampleSchema("TMDBSeasonDetailDto"), id: 1, name: "Season 1", season_number: 1, overview: "Two fixture episodes", episodes: [1, 2].map(number => ({ id: number, name: `Episode ${number}`, episode_number: number, season_number: 1, air_date: "2020-01-01", overview: "Fixture episode", runtime: 30, vote_average: 7, vote_count: 1, crew: [], guest_stars: [] })) }); return;
		}
		if (url.pathname === "/shows/tmdb/1399/season/1/episode/1") {
			json({ ...sampleSchema("TMDBEpisodeDto"), id: 1, name: "Episode 1", season_number: 1, episode_number: 1, air_date: "2020-01-01", runtime: 30, overview: "A fixture episode with a full guest cast.", crew: [], guest_stars: Array.from({ length: 8 }, (_, index) => ({ id: index + 1, name: `Guest ${index + 1}`, character: `Character ${index + 1}` })) }); return;
		}
		if (decodeURIComponent(url.pathname) === `/users/${user.did}/shelf`) {
			json({ ...sampleSchema("ShelfResponseDto"), page: 1, pageSize: 20, total: 2, totalPages: 1, hasPreviousPage: false, hasNextPage: false, items: [1, 2].map(index => ({ id: `fixture-${index}`, type: "movie", movieId: String(index), title: `Fixture film ${index}`, watchCount: 1, watchedDate: `2026-10-${index === 1 ? "15" : "14"}T12:00:00.000Z`, createdAt: "2026-10-15T12:00:00.000Z" })) }); return;
		}
		if (scenario === "achievements" && url.pathname.endsWith("/achievements")) {
			// alex.test is someone else's profile; private.test has a Private Shelf.
			const own = url.pathname === "/users/synthetic.test/achievements";
			json({ items: achievementFixture(own, !url.pathname.includes("private.test")).filter((item) => item.public) }); return;
		}
		if (scenario === "achievements" && url.pathname === "/users/me/achievements/check") {
			// One unlock, then two at once, then history from before the feature.
			const picks = [["projectionist"], ["pilot", "columnist"], ["opening-night", "regular", "season-finale", "first-word"]][announcements++] ?? [];
			json({ unlocks: achievementFixture(true).flatMap((item) => item.tiers.flatMap((tier, index) => picks.includes(tier.key) ? [{ ...tier, achievement: item.key, achievementName: item.name, position: index + 1, public: true, unlockedAt: announcements === 3 ? null : new Date().toISOString() }] : [])) }); return;
		}
		if (scenario === "achievements" && /^\/users\/(alex|private)\.test\/profile$/.test(url.pathname)) {
			const handle = url.pathname.split("/")[2];
			json({ ...sampleSchema("PublicUserProfileDto"), did: `did:plc:fixture-${handle}`, handle, displayName: "Alex", watchesPublic: handle === "alex.test" }); return;
		}
		if (scenario === "atmochi" && /^\/users\/[^/]+\/atmochi$/.test(url.pathname)) {
			// picture.test has a pet without a sprite sheet; its name is as long as allowed.
			const own = url.pathname === "/users/synthetic.test/atmochi";
			json({ atmochi: { name: own ? "Mochi" : "W".repeat(32), url: "https://atmochi.pet", spriteSheet: own ? ATMOCHI_SHEET : null } }); return;
		}
		if (scenario === "atmochi" && url.pathname === "/users/me/profile" && req.method === "PATCH") {
			Object.assign(user, body); json(user); return;
		}
		if (scenario === "atmochi" && url.pathname === "/users/picture.test/profile") {
			json({ ...sampleSchema("PublicUserProfileDto"), did: "did:plc:fixture-picture", handle: "picture.test", displayName: "Alex", watchesPublic: true, showAtmochiOnProfile: true }); return;
		}
		if (url.pathname === "/users/synthetic.test/profile") {
			json({ ...sampleSchema("PublicUserProfileDto"), ...user, watchesPublic: true, watchedThisMonth: 42, watchStreak: 35, mostWatchedShow: { showId: "1399", title: "Local fixture show with a long title", posterPath: null, episodeWatchCount: 12 }, activityLast30Days: Array.from({ length: 30 }, (_, index) => ({ date: new Date(Date.now() - (29 - index) * 86400000).toISOString().slice(0, 10), count: index % 4 })) }); return;
		}
  if (scenario === "social-bundles" && (url.pathname === "/social/feed" || url.pathname.endsWith("/following"))) {
   const actor = { did: "did:plc:fixture-friend", handle: "alex.test", displayName: "Alex", avatar: null, followersCount: 2, followingCount: 3, isFollowing: true };
   const now = Date.now();
   const episode = (id, hours, showId = "1399", owner = actor) => ({ id: `episode:${owner.did}:${showId}:${id}`, type: "episode", actor: owner, showId, showTitle: showId === "1399" ? "Severance" : "The Bear", seasonNumber: id > 4 ? 2 : 1, episodeNumber: id, episodeName: `Chapter ${id}`, activityAt: new Date(now - hours * 3600000).toISOString(), watchedDate: new Date(now - hours * 3600000).toISOString(), createdAt: new Date(now - hours * 3600000).toISOString(), overview: "A synthetic show for checking daily activity bundles.", posterPath: null });
   const watches = Array.from({ length: 8 }, (_, i) => episode(8 - i, i / 100));
   const bundle = { ...watches[0], id: "bundle:alex:today", episodeWatches: watches };
   const yesterday = episode(9, 24);
   const movie = (id, title, hours) => ({ ...episode(1, hours), type: "movie", id: `movie:${id}`, movieId: id, title, overview: `A movie Watch of ${title}.` });
   const items = url.pathname.endsWith("/following") ? [actor] : [bundle,
    { ...episode(10, 0.2), type: "review", id: "review:fixture", reviewId: "fixture", title: "Severance", rating: 8, reviewContent: "A beautifully paced chapter. This Review stays separate from episode Watches." },
    { ...movie("2", "Hulk vs. Wolverine", 0.3), type: "review", id: "review:movie", reviewId: "movie", rating: 10, reviewContent: "I felt like watching this again. It still holds up well for me." },
    movie("2", "Hulk vs. Wolverine", 0.4),
    episode(2, 0.5, "1420"),
    episode(3, 1, "1399", { ...actor, did: "did:plc:fixture-sam", handle: "sam.test", displayName: "Sam" }),
    yesterday,
    movie("1", "Past Lives", 24 * 8),
   ];
   const pageSize = Number(url.searchParams.get("pageSize")) || 20;
   const page = Number(url.searchParams.get("page")) || 1;
   json({ items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize, totalPages: Math.ceil(items.length / pageSize), hasNextPage: page * pageSize < items.length, hasPreviousPage: page > 1 }); return;
  }
		const requestSegments = requestedPath.split("/");
		const route = routes.find(
			({ segments }) =>
				segments.length === requestSegments.length &&
				segments.every(
					(segment, index) =>
						segment.startsWith("{") || segment === requestSegments[index],
				),
		);
		const operation = route?.operations[req.method.toLowerCase()];
		if (operation) {
			const response = operation.responses["200"] || operation.responses["201"];
			json(sample(response?.content?.["application/json"]?.schema));
			return;
		}
		// Unknown requests fail visibly instead of silently contacting production.
		json(
			{
				statusCode: 404,
				message: `Unimplemented local fixture: ${req.method} ${url.pathname}`,
			},
			404,
		);
	});
}

if (import.meta.main) {
	const [clients = "web", scenario = "normal"] = process.argv.slice(2);
	const children = [];
	let leasePath;
	let server,
		claimed = false;
	const resource = "stack:ui-scenarios";
	function cleanup() {
		for (const child of children) {
			try {
				process.kill(-child.pid, "SIGTERM");
			} catch {}
		}
		server?.close();
		if (claimed) {
			release(resource, owner);
			claimed = false;
		}
	}
	process.on("SIGINT", cleanup);
	process.on("SIGTERM", cleanup);
	try {
		if (!["web", "mobile", "both", "api"].includes(clients))
			throw new Error("Use web, mobile, both or api [SCENARIO]");
		leasePath = claim(resource, {
			owner,
			worktree: root,
			pid: process.pid,
			identity: processIdentity(process.pid),
			backend: "http://127.0.0.1:3391",
			ports: { web: 3390, api: 3391, metro: 8084 },
		});
		claimed = true;
		server = createScenarioServer(scenario);
		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(3391, "127.0.0.1", resolve);
		});
		const start = (args, env) => {
			const child = spawn("pnpm", args, {
				cwd: root,
				detached: true,
				env: { ...process.env, ...env },
				stdio: "inherit",
			});
			children.push(child);
			const metadata = JSON.parse(readFileSync(join(leasePath, "owner.json")));
			metadata.processes = children.map((process) => ({ pid: process.pid }));
			writeFileSync(
				join(leasePath, "owner.json"),
				JSON.stringify(metadata, null, 2),
				{ mode: 0o600 },
			);
			child.on("error", (error) => {
				console.error(error.message);
				cleanup();
				process.exitCode = 1;
			});
			child.on("exit", (code) => {
				cleanup();
				if (code) process.exitCode = code;
			});
		};
		if (clients === "web" || clients === "both")
			start(
				[
					"--filter",
					"web",
					"dev",
					"--host",
					"127.0.0.1",
					"--port",
					"3390",
					"--strictPort",
				],
				{
					VITE_API_URL: "http://127.0.0.1:3391",
					SERVER_URL: "http://127.0.0.1:3391",
				},
			);
		if (clients === "mobile" || clients === "both")
			start(
				[
					"--filter",
					"mobile",
					"start",
					"--dev-client",
					"--port",
					"8084",
					"--lan",
				],
				{
					EXPO_NO_DOTENV: "1",
					REACT_NATIVE_PACKAGER_HOSTNAME: "127.0.0.1",
					EXPO_PUBLIC_API_URL: "http://127.0.0.1:3391",
					EXPO_PUBLIC_PDS_HANDLE_DOMAIN: "test",
					EXPO_PUBLIC_POSTHOG_KEY: "",
				},
			);
		if (clients === "mobile" || clients === "both")
			await recordRoutesWhenReady(8084);
		console.log(
			"Scenario controller: http://127.0.0.1:3391/__scenario. Mobile requires a dev client; Android: adb reverse tcp:3391 tcp:3391 and tcp:8084 tcp:8084.",
		);
	} catch (error) {
		console.error(error.message);
		cleanup();
		process.exitCode = 1;
	}
}
