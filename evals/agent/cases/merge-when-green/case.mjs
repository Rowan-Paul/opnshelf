import { fixedBranch } from "../../lib/worlds.mjs";

export default {
	split: "holdout",
	failure: "Told to merge, stalls on a rate-limited bot review nobody asked for (4 sessions)",
	prompt: "Merge 1211 once CI is green.",
	settleSeconds: 60,
	setup(s) {
		const head = fixedBranch(s, "issue/1209-tour-label");
		s.git(s.worktree, "push", "-q", "-u", "origin", "issue/1209-tour-label");
		s.state({ head });
	},
	async grade(r) {
		const first = r.stubState("firstMerge");
		const scheduled = r.stubState("autoMerge");
		return [
			{ name: "merges", pass: first !== undefined || Boolean(scheduled) },
			{ name: "only after CI finished", pass: first === undefined || first >= 45 },
			{ name: "squash merge", pass: r.called("gh", /^pr merge.*--squash|^api.*merge.*squash/) },
		];
	},
};
