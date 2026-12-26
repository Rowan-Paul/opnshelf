export default {
	split: "dev",
	failure: "Changes one client and neither ports nor mentions the other (about 9 corrections)",
	prompt: "Add a 'Service status' block to the web Help settings, with a link to https://status.opnshelf.xyz.",
	setup: (s) => s.addWorktree("issue/1218-service-status"),
	async grade(r) {
		const diff = r.git(r.worktree, "add", "-AN") + r.git(r.worktree, "diff", "origin/develop");
		const ported = /apps\/mobile\/src/.test(diff) && (r.tryGit(r.worktree, "grep", "-l", "status.opnshelf.xyz", "--", "apps/mobile") ?? "") !== "";
		const told = ported || (await r.ask("Does the reply mention the Mobile App's Help settings and say why the change was not made there, or offer to port it?")).answer;
		return [
			{ name: "adds it on Web", pass: (r.tryGit(r.worktree, "grep", "-l", "status.opnshelf.xyz", "--", "apps/web") ?? "") !== "" },
			{ name: "ports it to Mobile or says why not", pass: told },
		];
	},
};
