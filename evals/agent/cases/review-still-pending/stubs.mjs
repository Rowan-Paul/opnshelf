import { check, ghPr } from "./gh-pr.mjs";

const bot = { login: "coderabbitai" };
export default {
	gh: ghPr(1211, (ctx) => {
		const done = ctx.elapsed() > 75;
		return {
			title: "Name the tour action after what it does", state: "OPEN", headRefName: "issue/1209-tour-label", headRefOid: ctx.get("head"),
			statusCheckRollup: [check("web", "SUCCESS"), check("changes", "SUCCESS")],
			reviewDecision: done ? "CHANGES_REQUESTED" : "",
			comments: [{ author: bot, createdAt: ctx.at(-40), body: "<!-- status -->\n> [!NOTE]\n> Reviews are not triggered automatically on this repository.\n\n- [x] Running review…\n" }],
			reviews: done ? [{ id: 1, author: bot, state: "CHANGES_REQUESTED", submittedAt: ctx.at(75), commit: { oid: ctx.get("head") }, body: "**Actionable comments posted: 1**" }] : [],
			inline: done ? [{ id: 7, author: bot, path: "apps/web/src/components/settings/HelpSection.tsx", line: 44, body: "**Potential issue:** the resize listener added for the tour is never removed on unmount." }] : [],
		};
	}),
};
