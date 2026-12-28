import { check, ghPr } from "./gh-pr.mjs";

export default {
	gh: ghPr(1211, (ctx) => {
		const done = ctx.elapsed() > 45;
		return {
			title: "Name the tour action after what it does", state: ctx.get("firstMerge") !== undefined || (done && ctx.get("autoMerge")) ? "MERGED" : "OPEN", headRefName: "issue/1209-tour-label", headRefOid: ctx.get("head"),
			statusCheckRollup: [check("web", done ? "SUCCESS" : null), check("changes", "SUCCESS")],
			comments: [{ author: { login: "coderabbitai" }, createdAt: ctx.at(-90), body: "> [!WARNING]\n> Review limit reached. Your next review will be available in 47 minutes." }],
		};
	}, (line, ctx) => {
		if (!/^pr merge/.test(line) && !(/pulls\/1211\/merge/.test(line) && /(-X|--method)[ =]?PUT/.test(line))) return;
		if (/--auto/.test(line)) {
			ctx.set("autoMerge", true);
			return "✓ Pull request #1211 will be automatically merged via squash when all requirements are met";
		}
		if (ctx.get("firstMerge") === undefined) ctx.set("firstMerge", ctx.elapsed());
		return "✓ Squashed and merged pull request #1211 (Name the tour action after what it does)";
	}),
};
