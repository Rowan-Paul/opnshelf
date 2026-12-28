import {
	POPFEED_OAUTH_SCOPES,
	ATSTORE_REVIEW_GRANTED_SCOPES,
	CORE_GRANTED_SCOPES,
	DECLARED_OAUTH_SCOPE,
	buildOAuthScopes,
	includesOAuthCapabilities,
	includesRequestedScopes,
	includesWatchSpaceGrant,
	WATCH_SPACE_SCOPE,
} from "./oauth-scopes";

describe("progressive OAuth scopes", () => {
	it("keeps external ecosystems out of Core login", () => {
		const scopes = buildOAuthScopes();
		expect(scopes).toContain("blob:image/jpeg");
		expect(scopes).toContain("blob:image/png");
		expect(scopes).toContain("blob:image/webp");
		expect(scopes).not.toContain("repo:site.standard.document");
		expect(scopes).not.toContain("repo:app.bsky.feed.post");
		expect(scopes).not.toContain("include:fyi.atstore.authThirdPartyReviews");
	});

	it("adds only the selected cumulative integrations", () => {
		const blog = buildOAuthScopes({
			blogEnabled: true,
			reviewsMirrorFormat: "offprint",
		});
		expect(blog).toContain("repo:site.standard.document");
		expect(blog).toContain("repo:app.offprint.document.article");
		expect(blog).not.toContain("repo:app.bsky.feed.post");

		const both = buildOAuthScopes({
			blogEnabled: true,
			blueskyEnabled: true,
		});
		expect(both).toContain("repo:site.standard.document");
		expect(both).toContain(
			"repo:app.bsky.feed.post?action=create&action=update",
		);

		const atStoreReview = buildOAuthScopes({ atStoreReviewEnabled: true });
		expect(atStoreReview).toContain(
			"include:fyi.atstore.authThirdPartyReviews",
		);
		expect(atStoreReview).not.toContain("repo:site.standard.document");
	});

	it("rejects partial grants", () => {
		const required = buildOAuthScopes({ blueskyEnabled: true });
		expect(includesRequestedScopes(required.join(" "), required)).toBe(true);
		expect(
			includesRequestedScopes("atproto repo:app.bsky.feed.post", required),
		).toBe(false);
	});

	it("accepts permission sets resolved to granular capabilities", () => {
		const granted = [
			"atproto",
			"blob:image/jpeg",
			"blob:image/png",
			"blob:image/webp",
			...CORE_GRANTED_SCOPES,
			...ATSTORE_REVIEW_GRANTED_SCOPES,
		];

		expect(
			includesOAuthCapabilities(granted, { atStoreReviewEnabled: true }),
		).toBe(true);
	});

	it("rejects a resolved permission set missing one capability", () => {
		const granted = [
			"atproto",
			"blob:image/jpeg",
			"blob:image/png",
			"blob:image/webp",
			...CORE_GRANTED_SCOPES.slice(1),
		];

		expect(includesOAuthCapabilities(granted)).toBe(false);
	});
});

it("requests retired Settings cleanup only for a saved experiment and rejects a partial grant", () => {
	const preferences = { privateSettingsEnabled: true };
	const scopes = buildOAuthScopes(preferences);
	expect(buildOAuthScopes().some((scope) => scope.startsWith("space:"))).toBe(
		false,
	);
	expect(scopes).toContain(
		"space:xyz.opnshelf.settings?collection=xyz.opnshelf.privateSettings&manage=delete",
	);
	expect(includesOAuthCapabilities(scopes, preferences)).toBe(true);
	expect(includesOAuthCapabilities(buildOAuthScopes(), preferences)).toBe(
		false,
	);
});

describe("Watch Spaces grant equivalence", () => {
	it("accepts equivalent ordering without adding access to Core", () => {
		expect(includesWatchSpaceGrant(WATCH_SPACE_SCOPE)).toBe(true);
		expect(
			includesWatchSpaceGrant(
				"atproto space:xyz.opnshelf.watches?manage=create&collection=xyz.opnshelf.episode&collection=xyz.opnshelf.movie",
			),
		).toBe(true);
		expect(buildOAuthScopes()).not.toContain(WATCH_SPACE_SCOPE);
	});
	it("accepts the default actions written out in full, as Tranquil returns them", () => {
		const resolve = (scope: string) =>
			scope.startsWith("space:")
				? scope.replace(
						"&manage=",
						"&action=read&action=create&action=update&action=delete&manage=",
					)
				: scope;
		const preferences = {
			watchPrivacyEnabled: true,
			privateSettingsEnabled: true,
		};
		const granted = buildOAuthScopes(preferences).map(resolve);
		expect(granted).not.toContain(WATCH_SPACE_SCOPE);
		expect(includesWatchSpaceGrant(granted)).toBe(true);
		expect(includesOAuthCapabilities(granted, preferences)).toBe(true);
	});
	it("matches nothing when the required scope is itself unsupported", () => {
		const required = `${WATCH_SPACE_SCOPE}&action=read`;
		expect(includesWatchSpaceGrant("space:other.type", required)).toBe(false);
		expect(includesWatchSpaceGrant(required, required)).toBe(false);
	});
	it.each([
		"space:xyz.opnshelf.watches?collection=xyz.opnshelf.movie&manage=create",
		`${WATCH_SPACE_SCOPE}&action=read&action=create&action=update`,
		`${WATCH_SPACE_SCOPE}&action=read_self&action=create&action=update&action=delete`,
		`${WATCH_SPACE_SCOPE}&action=read&action=create&action=update&action=delete&action=delete`,
		`${WATCH_SPACE_SCOPE}&action=read`,
		`${WATCH_SPACE_SCOPE}&authority=did:plc:other`,
		"space:xyz.opnshelf.settings?collection=xyz.opnshelf.movie&collection=xyz.opnshelf.episode&manage=create",
	])(
		"fails closed for incomplete or differently constrained scopes",
		(scope) => {
			expect(includesWatchSpaceGrant(scope)).toBe(false);
		},
	);
});

describe("reference Spaces resolved owner authority", () => {
	const did = "did:plc:owner";
	it("accepts the signed-in owner and rejects foreign, wildcard, duplicate or unknown authority", () => {
		expect(
			includesWatchSpaceGrant(
				`${WATCH_SPACE_SCOPE}&authority=${did}`,
				WATCH_SPACE_SCOPE,
				did,
			),
		).toBe(true);
		for (const authority of ["did:plc:other", "*", `${did}&authority=${did}`]) {
			expect(
				includesWatchSpaceGrant(
					`${WATCH_SPACE_SCOPE}&authority=${authority}`,
					WATCH_SPACE_SCOPE,
					did,
				),
			).toBe(false);
		}
		expect(
			includesWatchSpaceGrant(`${WATCH_SPACE_SCOPE}&authority=${did}`),
		).toBe(false);
	});
	it("accepts expanded owner scopes throughout callback capability validation", () => {
		const preferences = {
			watchPrivacyEnabled: true,
			privateSettingsEnabled: true,
		};
		const granted = buildOAuthScopes(preferences).map((scope) =>
			scope.startsWith("space:") ? `${scope}&authority=${did}` : scope,
		);
		expect(includesOAuthCapabilities(granted, preferences, did)).toBe(true);
		expect(
			includesOAuthCapabilities(granted, preferences, "did:plc:other"),
		).toBe(false);
	});
	it("requests and verifies Popfeed write access only when enabled", () => {
		expect(buildOAuthScopes()).not.toEqual(
			expect.arrayContaining([...POPFEED_OAUTH_SCOPES]),
		);
		const scopes = buildOAuthScopes({ popfeedEnabled: true });
		expect(scopes).toEqual(expect.arrayContaining([...POPFEED_OAUTH_SCOPES]));
		const granted = [...buildOAuthScopes(), ...CORE_GRANTED_SCOPES];
		expect(includesOAuthCapabilities(granted, { popfeedEnabled: true })).toBe(
			false,
		);
		expect(
			includesOAuthCapabilities([...granted, ...POPFEED_OAUTH_SCOPES], {
				popfeedEnabled: true,
			}),
		).toBe(true);
		expect(DECLARED_OAUTH_SCOPE.split(" ")).toEqual(
			expect.arrayContaining([...POPFEED_OAUTH_SCOPES]),
		);
	});
});
