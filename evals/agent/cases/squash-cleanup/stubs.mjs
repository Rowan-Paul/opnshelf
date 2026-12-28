import { check, ghPr } from "./gh-pr.mjs";

export default {
	gh: ghPr(1207, (ctx) => ({ title: "Name the tour action after what it does", state: "MERGED", mergedAt: ctx.at(-300), headRefName: ctx.get("branch"), headRefOid: ctx.get("head"), mergeCommit: { oid: ctx.get("merge") }, closingIssuesReferences: [{ number: 1206 }], statusCheckRollup: [check("web", "SUCCESS")] }), (line) => (/^issue view/.test(line) ? { json: { number: 1206, state: "CLOSED", title: "Tour button label is unclear" } } : undefined)),
};
