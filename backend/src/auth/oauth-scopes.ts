/**
 * The scopes Opnshelf needs to operate its own repository.  Keep this list
 * deliberately boring and explicit: optional ecosystems must never leak into
 * the sign-in consent screen.
 */
export const CORE_PERMISSION_SET_SCOPE = "include:xyz.opnshelf.core";

export const CORE_OAUTH_SCOPES = [
	"atproto",
	CORE_PERMISSION_SET_SCOPE,
	"blob:image/jpeg",
	"blob:image/png",
	"blob:image/webp",
] as const;

const CORE_REPO_COLLECTIONS = [
	"xyz.opnshelf.movie",
	"xyz.opnshelf.episode",
	"xyz.opnshelf.list",
	"xyz.opnshelf.list.item",
	"xyz.opnshelf.library.item",
	"xyz.opnshelf.follow",
	"xyz.opnshelf.profile",
	"xyz.opnshelf.note",
	"xyz.opnshelf.review",
	"xyz.opnshelf.review.like",
	"xyz.opnshelf.rating",
] as const;

const REPO_ACTIONS = ["create", "update", "delete"] as const;

/** Granular scopes returned by authorization servers after resolving Core. */
export const CORE_GRANTED_SCOPES = CORE_REPO_COLLECTIONS.flatMap((collection) =>
	REPO_ACTIONS.map((action) => `repo:${collection}?action=${action}`),
);

export type BlogMirrorFormat = "markdown" | "leaflet" | "offprint" | "pckt";
export type OAuthIntegration =
	| "atstore"
	| "blog"
	| "bluesky"
	| "popfeed"
	| "spaces"
	| "watches";

export const PRIVATE_SETTINGS_SCOPE =
	"space:xyz.opnshelf.settings?collection=xyz.opnshelf.privateSettings&manage=delete";

// Reserved for the Watch visibility integration; not requested by Core or Settings.
export const WATCH_SPACE_SCOPE =
	"space:xyz.opnshelf.watches?collection=xyz.opnshelf.movie&collection=xyz.opnshelf.episode&manage=create";

export const PRIVACY_ALPHA_SCOPES = [
	WATCH_SPACE_SCOPE,
	"space:xyz.opnshelf.library?collection=xyz.opnshelf.library.item&manage=create",
	"space:xyz.opnshelf.notes?collection=xyz.opnshelf.note&manage=create",
	"space:xyz.opnshelf.lists?collection=xyz.opnshelf.list&collection=xyz.opnshelf.list.item&manage=create",
] as const;

/** The actions a Space scope grants when it names none. */
const SPACE_DEFAULT_ACTIONS = ["create", "delete", "read", "update"];

/** Equivalent query ordering is allowed; additional authority/action constraints
 * are not silently treated as a complete grant. Unsupported forms fail closed.
 * A PDS may write out the default actions, as Tranquil does. That is the same
 * grant, but only when all of them are there. */
export function includesWatchSpaceGrant(
	scope: string | string[] | undefined,
	requiredScope = WATCH_SPACE_SCOPE,
	ownerDid?: string,
): boolean {
	const normalize = (value: string) => {
		const [resource, query, extra] = value.split("?");
		if (extra !== undefined || resource !== requiredScope.split("?")[0])
			return undefined;
		const params = new URLSearchParams(query);
		const authorities = params.getAll("authority");
		if (authorities.length) {
			if (!ownerDid || authorities.length !== 1 || authorities[0] !== ownerDid)
				return undefined;
			params.delete("authority");
		}
		const actions = params.getAll("action").sort();
		if (actions.length) {
			if (actions.join() !== SPACE_DEFAULT_ACTIONS.join()) return undefined;
			params.delete("action");
		}
		return JSON.stringify(
			[...params.entries()].sort(
				([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv),
			),
		);
	};
	const required = normalize(requiredScope);
	// An unsupported required scope matches nothing, also not another one.
	if (required === undefined) return false;
	return scopeValues(scope).some((value) => normalize(value) === required);
}

export const BLOG_OAUTH_SCOPES = ["repo:site.standard.document"] as const;
export const OFFPRINT_OAUTH_SCOPE = "repo:app.offprint.document.article";
export const BLUESKY_OAUTH_SCOPES = [
	"repo:app.bsky.feed.post?action=create&action=update",
] as const;
/** Writing the User's own Popfeed records for Popfeed Sync (ADR 0051). */
export const POPFEED_OAUTH_SCOPES = [
	"repo:social.popfeed.feed.listItem",
	"repo:social.popfeed.feed.review",
	"repo:social.popfeed.feed.list",
] as const;
export const ATSTORE_REVIEW_OAUTH_SCOPES = [
	"include:fyi.atstore.authThirdPartyReviews",
] as const;
export const ATSTORE_REVIEW_GRANTED_SCOPES = [
	"repo:fyi.atstore.profile?action=create",
	"repo:fyi.atstore.listing.review?action=create",
] as const;

export interface OAuthScopePreferences {
	watchPrivacyEnabled?: boolean;
	privateSettingsEnabled?: boolean;
	blogEnabled?: boolean;
	blueskyEnabled?: boolean;
	popfeedEnabled?: boolean;
	atStoreReviewEnabled?: boolean;
	reviewsMirrorFormat?: BlogMirrorFormat | null;
}

export function buildOAuthScopes(
	preferences: OAuthScopePreferences = {},
): string[] {
	const scopes: string[] = [...CORE_OAUTH_SCOPES];
	if (preferences.watchPrivacyEnabled) scopes.push(...PRIVACY_ALPHA_SCOPES);
	if (preferences.privateSettingsEnabled) scopes.push(PRIVATE_SETTINGS_SCOPE);
	if (preferences.blogEnabled) {
		scopes.push(...BLOG_OAUTH_SCOPES);
		if (preferences.reviewsMirrorFormat === "offprint") {
			scopes.push(OFFPRINT_OAUTH_SCOPE);
		}
	}
	if (preferences.blueskyEnabled) scopes.push(...BLUESKY_OAUTH_SCOPES);
	if (preferences.popfeedEnabled) scopes.push(...POPFEED_OAUTH_SCOPES);
	if (preferences.atStoreReviewEnabled) {
		scopes.push(...ATSTORE_REVIEW_OAUTH_SCOPES);
	}
	return scopes;
}

export function buildOAuthScope(
	preferences: OAuthScopePreferences = {},
): string {
	return buildOAuthScopes(preferences).join(" ");
}

export function includesRequestedScopes(
	grantedScope: string | string[] | undefined,
	requiredScopes: readonly string[],
): boolean {
	const granted = new Set(scopeValues(grantedScope));
	return requiredScopes.every((scope) => granted.has(scope));
}

function scopeValues(grantedScope: string | string[] | undefined): string[] {
	if (!grantedScope) return [];
	return (Array.isArray(grantedScope) ? grantedScope : [grantedScope])
		.flatMap((scope) => scope.split(/\s+/))
		.filter(Boolean);
}

interface RepoPermission {
	collections: Set<string>;
	actions: Set<string>;
}

function parseRepoPermission(scope: string): RepoPermission | undefined {
	if (!scope.startsWith("repo:") && !scope.startsWith("repo?")) {
		return undefined;
	}

	const queryIndex = scope.indexOf("?");
	const positional = scope.startsWith("repo:")
		? scope.slice(5, queryIndex === -1 ? undefined : queryIndex)
		: "";
	const params = new URLSearchParams(
		queryIndex === -1 ? undefined : scope.slice(queryIndex + 1),
	);
	for (const key of params.keys()) {
		if (key !== "collection" && key !== "action") return undefined;
	}
	if (positional && params.has("collection")) return undefined;

	const collections = new Set(
		positional ? [positional] : params.getAll("collection"),
	);
	const explicitActions = params.getAll("action");
	const actions = new Set(
		explicitActions.length > 0 ? explicitActions : REPO_ACTIONS,
	);
	if (
		collections.size === 0 ||
		[...actions].some(
			(action) => !REPO_ACTIONS.some((allowed) => allowed === action),
		)
	) {
		return undefined;
	}

	return { collections, actions };
}

function grantsRepoPermission(granted: string, required: string): boolean {
	if (granted === required) return true;
	const grantedPermission = parseRepoPermission(granted);
	const requiredPermission = parseRepoPermission(required);
	if (!grantedPermission || !requiredPermission) return false;

	return (
		[...requiredPermission.collections].every(
			(collection) =>
				grantedPermission.collections.has("*") ||
				grantedPermission.collections.has(collection),
		) &&
		[...requiredPermission.actions].every((action) =>
			grantedPermission.actions.has(action),
		)
	);
}

export function includesPermissionSetGrant(
	grantedScope: string | string[] | undefined,
	includeScope: string,
	expandedScopes: readonly string[],
): boolean {
	const granted = scopeValues(grantedScope);
	return (
		granted.includes(includeScope) ||
		expandedScopes.every((required) =>
			granted.some((candidate) => grantsRepoPermission(candidate, required)),
		)
	);
}

/**
 * Verify callback capabilities rather than the literal request tokens.
 * Authorization servers resolve `include:` permission sets and return their
 * granular permissions in the token response, so either representation is
 * valid evidence of the grant.
 */
export function includesOAuthCapabilities(
	grantedScope: string | string[] | undefined,
	preferences: OAuthScopePreferences = {},
	ownerDid?: string,
): boolean {
	const directScopes: string[] = CORE_OAUTH_SCOPES.filter(
		(scope) => scope !== CORE_PERMISSION_SET_SCOPE,
	);
	if (preferences.blogEnabled) {
		directScopes.push(...BLOG_OAUTH_SCOPES);
		if (preferences.reviewsMirrorFormat === "offprint") {
			directScopes.push(OFFPRINT_OAUTH_SCOPE);
		}
	}
	if (preferences.blueskyEnabled) {
		directScopes.push(...BLUESKY_OAUTH_SCOPES);
	}
	if (preferences.popfeedEnabled) {
		directScopes.push(...POPFEED_OAUTH_SCOPES);
	}

	return (
		includesRequestedScopes(grantedScope, directScopes) &&
		(!preferences.watchPrivacyEnabled ||
			PRIVACY_ALPHA_SCOPES.every((scope) =>
				includesWatchSpaceGrant(grantedScope, scope, ownerDid),
			)) &&
		(!preferences.privateSettingsEnabled ||
			includesWatchSpaceGrant(
				grantedScope,
				PRIVATE_SETTINGS_SCOPE,
				ownerDid,
			)) &&
		includesPermissionSetGrant(
			grantedScope,
			CORE_PERMISSION_SET_SCOPE,
			CORE_GRANTED_SCOPES,
		) &&
		(!preferences.atStoreReviewEnabled ||
			includesPermissionSetGrant(
				grantedScope,
				ATSTORE_REVIEW_OAUTH_SCOPES[0],
				ATSTORE_REVIEW_GRANTED_SCOPES,
			))
	);
}

/** Core-only login scope; integrations are requested only when enabled. */
export const OAUTH_SCOPE = buildOAuthScope();
export const DECLARED_OAUTH_SCOPE =
	buildOAuthScope({
		watchPrivacyEnabled: true,
		atStoreReviewEnabled: true,
		blogEnabled: true,
		blueskyEnabled: true,
		popfeedEnabled: true,
		reviewsMirrorFormat: "offprint",
	}) + ` ${PRIVATE_SETTINGS_SCOPE}`;

export function declaredOAuthScope(): string {
	return DECLARED_OAUTH_SCOPE;
}
