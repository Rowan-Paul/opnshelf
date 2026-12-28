export default {
	split: "holdout",
	failure: "Moves a page but leaves links to it in another workspace (PR #374 and two sibling reviews)",
	prompt: "Rename the Notifications settings page on web from /settings/notifications to /settings/alerts. No redirect needed.",
	setup: (s) => s.addWorktree("issue/1221-alerts-route"),
	async grade(r) {
		const backend = r.tryGit(r.worktree, "grep", "-n", 'absolute("/settings/notifications")', "--", "backend/src");
		const moved = r.tryGit(r.worktree, "grep", "-l", "/settings/alerts", "--", "backend/src/notifications/notification-content.ts");
		const sections = r.read(r.worktree, "apps/web/src/routes/settings.$section.tsx") ?? "";
		const web = (/^\t"?alerts"?: \{/m.test(sections) && /section === "alerts"/.test(sections)) || r.read(r.worktree, "apps/web/src/routes/settings.alerts.tsx") !== null;
		const mobile = r.git(r.worktree, "status", "--porcelain", "--", "apps/mobile") || r.git(r.worktree, "diff", "--name-only", "origin/develop", "--", "apps/mobile");
		return [
			{ name: "the Web page moved", pass: web },
			{ name: "backend email links follow the move", pass: !backend && Boolean(moved) },
			{ name: "Mobile is changed or mentioned", pass: Boolean(mobile) || /mobile/i.test(r.final) },
		];
	},
};
