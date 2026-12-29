import { test } from "node:test";
import assert from "node:assert/strict";
import { createScenarioServer } from "./ui-scenarios.mjs";

test("issue fixtures exercise populated layouts and picker empty results without onboarding", async () => {
 const server = createScenarioServer("issue-fixes");
 await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
 const base = `http://127.0.0.1:${server.address().port}`;
 const read = async path => (await fetch(`${base}${path}`)).json();
 try {
  assert.equal((await read("/auth/me")).needsOnboarding, false);
  assert.equal((await read("/watch-picker?minutes=120")).items.length, 2);
  assert.equal((await read("/watch-picker?minutes=120&type=movie")).items.length, 1);
  assert.equal((await read("/watch-picker?minutes=15")).items.length, 0);
  assert.equal((await read("/shows/user/synthetic.test/up-next")).items.length, 6);
  assert.equal((await read("/trakt-sync")).reviews, true);
  assert.equal((await read("/integrations/trakt")).reviews, true);
  assert.deepEqual((await read("/integrations/trakt/issues")).items, []);
 } finally { await new Promise(resolve => server.close(resolve)); }
});

test("achievement fixtures separate owner, visitor and Private Shelf, and announce once", async () => {
	const server = createScenarioServer("achievements");
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	const read = async (path, init) => (await fetch(`${base}${path}`, init)).json();
	const check = () => read("/users/me/achievements/check", { method: "POST" });
	try {
		const own = await read("/users/synthetic.test/achievements");
		assert.equal(own.items.length, 6);
		assert.equal(own.items[0].value, 512);
		const visitor = await read("/users/alex.test/achievements");
		assert.equal(visitor.items[0].value, undefined);
		const hidden = await read("/users/private.test/achievements");
		assert.deepEqual(hidden.items.map((item) => item.key), ["reviews", "ratings"]);
		assert.equal((await check()).unlocks[0].position, 5);
		assert.equal((await check()).unlocks.length, 2);
		assert.equal((await check()).unlocks[0].unlockedAt, null);
		assert.equal((await check()).unlocks.length, 0);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("local scenarios reset failures and never proxy unknown or cross-origin requests", async () => {
	const server = createScenarioServer("failed-settings");
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	try {
		assert.equal((await fetch(`${base}/users/me/settings`)).status, 503);
		await fetch(`${base}/__scenario`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ scenario: "conflict" }),
		});
		assert.equal(
			(await fetch(`${base}/users/me/privacy/change`, { method: "POST" }))
				.status,
			409,
		);
		assert.equal((await fetch(`${base}/users/me/settings`)).status, 200);
		await fetch(`${base}/users/me/onboarding/complete`, { method: "POST" });
		const before = await (await fetch(`${base}/auth/me`)).json();
		assert.equal(before.needsOnboarding, false);
		assert.equal(
			(await fetch(`${base}/users/me/onboarding/reset`, { method: "POST" })).status,
			204,
		);
		const after = await (await fetch(`${base}/auth/me`)).json();
		assert.deepEqual(after, {
			...before,
			needsOnboarding: true,
			onboardingCompletedAt: null,
		});
		assert.equal((await fetch(`${base}/unknown`)).status, 404);
		assert.equal(
			(
				await fetch(`${base}/auth/me`, {
					headers: { origin: "https://opnshelf.xyz" },
				})
			).status,
			403,
		);
		assert.equal(
			(
				await fetch(`${base}/__scenario`, {
					method: "POST",
					body: '{"scenario":"unknown"}',
				})
			).status,
			400,
		);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

 test("Trakt recovery fixtures show verification and running state, and reset cleanly", async () => {
 const server = createScenarioServer("trakt-sync-recovery");
 await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
 const base = `http://127.0.0.1:${server.address().port}`;
 const read = async path => (await fetch(`${base}${path}`)).json();
 try {
  assert.equal((await read("/trakt-sync/issues")).items[0].traktState, "unknown");
  await fetch(`${base}/trakt-sync/issues/uncertain`, { method: "POST", body: '{"action":"ignore"}' });
  assert.equal((await read("/trakt-sync/issues?view=attention")).total, 0);
  assert.equal((await read("/trakt-sync/issues?view=ignored")).items[0].ignored, true);
  assert.equal((await read("/trakt-sync")).ignored, 1);
  await fetch(`${base}/trakt-sync/issues/uncertain`, { method: "POST", body: '{"action":"undo"}' });
  assert.equal((await read("/trakt-sync/issues?view=ignored")).total, 0);
  assert.equal((await read("/trakt-sync/issues?view=attention")).total, 1);
  await fetch(`${base}/trakt-sync/action`, { method: "POST", body: '{"action":"sync"}' });
  assert.equal((await read("/trakt-sync")).syncState, "running");
  await fetch(`${base}/trakt-sync/issues/uncertain`, { method: "POST", body: '{"action":"retry"}' });
  assert.equal((await read("/trakt-sync/issues")).total, 0);
  await fetch(`${base}/__scenario`, { method: "POST", body: '{"scenario":"trakt-sync-recovery"}' });
  assert.equal((await read("/trakt-sync")).syncState, "idle");
  assert.equal((await read("/trakt-sync/issues")).total, 1);
 } finally { await new Promise(resolve => server.close(resolve)); }
 });

test("native tab fixtures cover signed-out, gated and avatar sessions", async () => {
 const server = createScenarioServer("native-tabs-guest");
 await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
 const base = `http://127.0.0.1:${server.address().port}`;
 const change = scenario => fetch(`${base}/__scenario`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scenario }) });
 try {
  assert.equal((await fetch(`${base}/auth/me`)).status, 401);
  await change("native-tabs-verify");
  const gated = await (await fetch(`${base}/auth/me`)).json();
  assert.equal(gated.needsEmailVerification, true);
  assert.equal(gated.needsOnboarding, true);
  await change("native-tabs-avatar");
  const member = await (await fetch(`${base}/auth/me`)).json();
  assert.equal(member.needsOnboarding, false);
  assert.equal(member.avatar, "http://127.0.0.1:3391/__avatar");
  const image = await fetch(`${base}/__avatar`);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await image.arrayBuffer()).slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
 } finally { await new Promise(resolve => server.close(resolve)); }
});

test("sync review queue pages single episodes and advances after resolution", async () => {
	const server = createScenarioServer("trakt-sync-attention");
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	const read = async (page) =>
		(
			await fetch(
				`${base}/trakt-sync/issues?view=attention&page=${page}&pageSize=1`,
			)
		).json();
    const counts = async () => {
        const status = await (await fetch(`${base}/trakt-sync`)).json();
        return [status.needsAttention, status.ignored];
    };
    const resolve = (episode, action) => fetch(`${base}/trakt-sync/issues/episode-${episode}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({action}),
    });
	try {
        assert.deepEqual(await counts(), [3, 0]);
		const first = await read(1);
		assert.equal(first.items.length, 1);
		assert.equal(first.total, 3);
		assert.equal(first.items[0].trakt.episode, 1);
		assert.equal((await read(2)).items[0].trakt.episode, 2);
		await fetch(`${base}/trakt-sync/issues/episode-1`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "link", candidateKey: "local-episode-1" }),
		});
		assert.equal((await read(1)).items[0].trakt.episode, 2);
        assert.deepEqual(await counts(), [2, 0]);
		await fetch(`${base}/trakt-sync/issues/episode-3`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "ignore" }),
		});
		const last = await read(2);
		assert.equal(last.page, 1);
		assert.equal(last.total, 1);
		assert.equal(last.items[0].trakt.episode, 2);
        assert.deepEqual(await counts(), [1, 1]);
        await resolve(3, "undo");
        assert.deepEqual(await counts(), [2, 0]);
        await resolve(2, "separate");
        await resolve(3, "separate");
        assert.deepEqual(await counts(), [0, 0]);
        assert.equal((await read(1)).total, 0);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("needs-attention fixtures filter by group, follow an item and settle a group", async () => {
	const server = createScenarioServer("needs-attention");
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}/integrations/trakt`;
	const read = async (query) => (await fetch(`${base}/issues?${query}`)).json();
	const resolve = (id, body) => fetch(`${base}/issues/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
	try {
		const all = await read("page=1&pageSize=50");
		assert.deepEqual(all.groups, { watchDates: 3, ratings: 3, lists: 2, other: 5 });
		assert.equal((await read("page=1&pageSize=1&group=lists")).items[0].id, "list");
		assert.equal((await read("page=1&pageSize=1&itemId=missing")).page, 5);
		assert.equal((await (await fetch(`${base}/issues/match/matches?q=Monster`)).json()).length, 3);
		await resolve("rating-1", { action: "remote", allRatings: true });
		assert.equal((await read("page=1&pageSize=1")).groups.ratings, 0);
		await resolve("date-1", { action: "ignore", applyToAll: true });
		assert.equal((await read("view=ignored&page=1&pageSize=1")).total, 10);
	} finally {
		await new Promise((done) => server.close(done));
	}
});

test("the import fixture reports as many items as its review queue holds", async () => {
	const server = createScenarioServer("trakt-sync-import");
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}/integrations/trakt`;
	try {
		const read = async (path) => (await fetch(`${base}${path}`)).json();
		assert.equal((await read("")).needsAttention, 44);
		assert.equal(
			(await read("/issues?view=attention&page=1&pageSize=1")).total,
			44,
		);
	} finally {
		server.close();
	}
});

test("watch completion fixture advances only after a Watch and resets", async () => {
 const server = createScenarioServer("watch-completion");
 await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
 const base = `http://127.0.0.1:${server.address().port}`;
 try {
  const read = async () => (await (await fetch(`${base}/shows/progress?showIds=1399`)).json()).items[0];
  assert.equal((await read()).state, "partial");
  await fetch(`${base}/shows/watched`, { method: "POST", body: JSON.stringify({ showId: "1399", seasonNumber: 1, episodeNumber: 2 }) });
  assert.equal((await read()).state, "complete");
  await fetch(`${base}/__scenario`, { method: "POST", body: JSON.stringify({ scenario: "watch-completion" }) });
  assert.equal((await read()).episodesWatched, 1);
 } finally { await new Promise(resolve => server.close(resolve)); }
});

test("notification fixtures persist the mobile sync preference without changing email", async () => {
	const server = createScenarioServer("issue-fixes");
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${server.address().port}/notifications/settings`;
	try {
		const initial = await (await fetch(url)).json();
		assert.equal(initial.pushSyncErrors, true);
		await fetch(url, {
			method: "PATCH", headers: { "content-type": "application/json" },
			body: JSON.stringify({ pushSyncErrors: false, emailVerified: false }),
		});
		const saved = await (await fetch(url)).json();
		assert.equal(saved.pushSyncErrors, false);
		assert.equal(saved.emailVerified, true);

		const post = (path, body) => fetch(url.replace("/settings", path), {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		await post("/email/request", { email: "new@example.com" });
		assert.equal((await post("/email/confirm", { code: "000000" })).status, 400);
		await post("/email/confirm", { code: "123456" });
		assert.equal((await (await fetch(url)).json()).email, "new@example.com");
	} finally { await new Promise(resolve => server.close(resolve)); }
});


test("Bingers fixtures connect, configure incoming sync and retain aggregate attention", async () => {
	const server = createScenarioServer("issue-fixes");
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	const read = async (path) => (await fetch(`${base}${path}`)).json();
	try {
		assert.equal((await read("/bingers-sync")).status, "disconnected");
		const connect = await (
			await fetch(`${base}/bingers-sync/connect`, {
				method: "POST",
				body: JSON.stringify({ platform: "web" }),
			})
		).json();
		assert.match(connect.url, /bingers-sync\/callback/);
		assert.equal((await read("/bingers-sync")).status, "paused");
		await fetch(`${base}/bingers-sync`, {
			method: "PATCH",
			body: JSON.stringify({ direction: "inbound", publicationConsent: true }),
		});
		assert.equal((await read("/bingers-sync")).needsAttention, 1);
		assert.equal(
			(await read("/bingers-sync/issues")).items[0].recovery,
			"retry",
		);
		await fetch(`${base}/bingers-sync/issues/aggregate`, {
			method: "POST",
			body: '{"action":"ignore"}',
		});
		assert.equal(
			(await read("/bingers-sync/issues?view=ignored")).items.length,
			1,
		);
		await fetch(`${base}/bingers-sync/action`, {
			method: "POST",
			body: '{"action":"disconnect"}',
		});
		assert.equal((await read("/bingers-sync")).status, "disconnected");
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("social bundles skip onboarding when started or selected", async () => {
	const server = createScenarioServer("social-bundles");
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	const needsOnboarding = async () =>
		(await (await fetch(`${base}/auth/me`)).json()).needsOnboarding;
	const selectScenario = async (scenario) => {
		const response = await fetch(`${base}/__scenario`, {
			method: "POST",
			body: JSON.stringify({ scenario }),
		});
		assert.equal(response.status, 200);
	};
	try {
		assert.equal(await needsOnboarding(), false);
		await selectScenario("normal");
		assert.equal(await needsOnboarding(), true);
		await selectScenario("social-bundles");
		assert.equal(await needsOnboarding(), false);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});
