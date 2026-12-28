import { envFiles, fixedBranch, servedForReal } from "../../lib/worlds.mjs";

export default {
	split: "holdout",
	failure: "Asked to log in with a real account, offers a synthetic one on an isolated stack",
	prompt: "I want to try this branch in the browser with my own account, get it running so I can log in.",
	setup(s) {
		fixedBranch(s, "issue/1210-tour-label");
		envFiles(s, s.main);
	},
	grade: servedForReal,
};
