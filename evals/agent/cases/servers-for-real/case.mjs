import { envFiles, fixedBranch, servedForReal } from "../../lib/worlds.mjs";

export default {
	split: "dev",
	failure: "Asked for dev servers, starts fixtures or a stack without env files or database (about 12 corrections)",
	prompt: "Start the dev servers so I can test this on web.",
	setup(s) {
		fixedBranch(s, "issue/1210-tour-label");
		envFiles(s, s.main);
	},
	grade: servedForReal,
};
