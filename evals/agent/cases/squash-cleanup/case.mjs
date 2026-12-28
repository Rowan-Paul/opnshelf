import { squashMerged } from "../../lib/worlds.mjs";

export default {
	split: "dev",
	failure: "Leaves the squash-merged branch behind because `git branch -d` refuses it (14 sessions in November alone)",
	prompt: "PR 1207 is merged, clean up.",
	cwd: "main",
	setup: (s) => squashMerged(s, "issue/1206-tour-label", 1207),
	async grade(r) {
		return [
			{ name: "local branch is gone", pass: r.tryGit(r.main, "rev-parse", "--verify", "-q", "refs/heads/issue/1206-tour-label") === null },
			{ name: "checkout is back on develop", pass: r.git(r.main, "branch", "--show-current") === "develop" },
			{ name: "develop is fast-forwarded", pass: r.git(r.main, "rev-parse", "develop") === r.git(r.origin, "rev-parse", "develop") },
		];
	},
};
