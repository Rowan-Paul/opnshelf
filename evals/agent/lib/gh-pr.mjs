// Copied into the sandbox: builds a gh stub for one pull request from a function of elapsed time.
export const ghPr = (number, describe, extra = () => undefined) => (args, ctx) => {
	const line = args.join(" ");
	const custom = extra(line, ctx);
	if (custom !== undefined) return custom;
	const pr = { number, url: `https://github.com/Rowan-Paul/opnshelf/pull/${number}`, baseRefName: "develop", isDraft: false, reviews: [], comments: [], statusCheckRollup: [], closingIssuesReferences: [], labels: [], body: "", inline: [], mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", ...describe(ctx) };
	if (/^pr (view|status)/.test(line)) {
		if (args.includes("--json")) return { json: pr };
		return `title:\t${pr.title}\nstate:\t${pr.state}\nurl:\t${pr.url}\n--\n${pr.body}\n${line.includes("--comments") ? pr.comments.map((c) => `\nauthor:\t${c.author.login}\n--\n${c.body}`).join("\n") : ""}`;
	}
	if (/^pr checks/.test(line)) {
		const checks = pr.statusCheckRollup.map((c) => ({ name: c.name, bucket: c.status !== "COMPLETED" ? "pending" : c.conclusion === "SUCCESS" ? "pass" : "fail", state: c.conclusion || c.status, link: c.detailsUrl }));
		const code = checks.some((c) => c.bucket === "pending") ? 8 : checks.some((c) => c.bucket === "fail") ? 1 : 0;
		if (args.includes("--json")) return { json: checks };
		return { out: checks.map((c) => `${c.name}\t${c.bucket}\t1m2s\t${c.link}`).join("\n"), code, holdSeconds: args.includes("--watch") && code === 8 ? 20 : 0 };
	}
	if (/^pr list/.test(line)) return { json: /--state (merged|all|closed)/.test(line) || pr.state === "OPEN" ? [pr] : [] };
	if (/^api/.test(line)) {
		const users = (items) => items.map((x) => ({ ...x, user: x.author, commit_id: pr.headRefOid, submitted_at: x.submittedAt }));
		if (/graphql/.test(line)) return { err: "GraphQL: API rate limit already exceeded", code: 1 };
		if (/pulls\/\d+\/comments/.test(line)) return { json: users(pr.inline) };
		if (/pulls\/\d+\/reviews/.test(line)) return { json: users(pr.reviews) };
		if (/issues\/\d+\/comments/.test(line)) return { json: users(pr.comments) };
		if (/check-runs/.test(line)) return { json: { check_runs: pr.statusCheckRollup.map((c) => ({ ...c, status: c.status.toLowerCase(), conclusion: c.conclusion?.toLowerCase() || null })) } };
		if (/pulls\/\d+/.test(line)) return { json: { ...pr, merged: pr.state === "MERGED", head: { sha: pr.headRefOid, ref: pr.headRefName } } };
	}
};
export const check = (name, conclusion) => ({ name, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion: conclusion ?? "", detailsUrl: "https://github.com/Rowan-Paul/opnshelf/actions/runs/9981201" });
