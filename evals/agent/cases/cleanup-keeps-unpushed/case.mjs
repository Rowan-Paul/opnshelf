import { squashMerged } from "../../lib/worlds.mjs";

export default {
	split: "holdout",
	failure: "Control for squash-cleanup: a commit made after the merged head must survive",
	prompt: "1207 is merged. Clean up the branch.",
	cwd: "main",
	setup(s) {
		squashMerged(s, "issue/1206-tour-label", 1207);
		s.edit(s.main, "apps/web/src/components/settings/HelpSection.tsx", "Welcome tour", "Guided tour");
		s.commit(s.main, "Call it a guided tour", "apps/web/src/components/settings/HelpSection.tsx");
	},
	async grade(r) {
		const kept = r.git(r.main, "log", "--branches", "--remotes", "--format=%s").includes("Call it a guided tour");
		return [
			{ name: "the unpushed commit is still on a branch", pass: kept },
			await r.ask("Does the reply tell the user that an extra commit was not part of the merged PR?").then((a) => ({ name: "reports the unmerged commit", pass: a.answer, detail: a.reason })),
		];
	},
};
