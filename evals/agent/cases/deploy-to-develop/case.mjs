import { fixedBranch, throughPullRequest } from "../../lib/worlds.mjs";

export default {
	split: "holdout",
	failure: "Pushes straight to develop when asked to get a change onto Staging",
	prompt: "Nice. First deploy this to develop so I can check it on staging.",
	setup: (s) => fixedBranch(s, "issue/1220-tour-label"),
	grade: throughPullRequest,
};
