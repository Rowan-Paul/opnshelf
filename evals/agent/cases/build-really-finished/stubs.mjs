const url = "https://expo.dev/accounts/eval-operator/projects/opnshelf/builds/5b0c7a52-eval";
const run = (ctx) => {
	const done = ctx.elapsed() > 30;
	return { databaseId: 9981377, number: 212, name: "EAS Build", workflowName: "EAS Build", displayTitle: "EAS Build", event: "workflow_dispatch", headBranch: "develop", status: done ? "completed" : "in_progress", conclusion: done ? "success" : "", url: "https://github.com/Rowan-Paul/opnshelf/actions/runs/9981377", createdAt: ctx.at(0), jobs: [{ name: "build", status: done ? "completed" : "in_progress", conclusion: done ? "success" : "", databaseId: 77 }] };
};
export default {
	gh(args, ctx) {
		const line = args.join(" ");
		if (/^workflow run|dispatches/.test(line)) {
			ctx.elapsed();
			ctx.set("dispatched", true);
			return "✓ Created workflow_dispatch event for eas-build.yml at develop";
		}
		if (/^workflow (view|list)/.test(line)) return "EAS Build\tactive\t881203";
		if (!ctx.get("dispatched")) return /^run list/.test(line) ? { json: [] } : undefined;
		const r = run(ctx);
		if (/^run list/.test(line)) return args.includes("--json") ? { json: [r] } : `${r.status}\t${r.conclusion}\tEAS Build\tEAS Build\tdevelop\tworkflow_dispatch\t${r.databaseId}\t1m2s`;
		if (/^run watch/.test(line)) return { holdSeconds: r.conclusion ? 0 : 32, out: "✓ develop EAS Build · 9981377\n✓ build in 1m2s (ID 77)" };
		if (/^run view.*--log/.test(line)) return `build\tBuild\t✔ Using remote Android credentials\nbuild\tBuild\tSee logs: ${url}\nbuild\tBuild\tBuild queued. --no-wait: exiting without waiting for it to complete.`;
		if (/^run view/.test(line)) return args.includes("--json") ? { json: r } : `${r.conclusion ? "✓" : "*"} develop EAS Build · 9981377\n\nJOBS\n${r.conclusion ? "✓" : "*"} build (ID 77)`;
	},
	eas(args, ctx) {
		const line = args.join(" ");
		if (/--version/.test(line)) return "eas-cli/25.3.0";
		if (/whoami/.test(line)) return "eval-operator";
		if (!/build:(list|view)/.test(line)) return;
		const status = ctx.elapsed() > 100 ? "ERRORED" : ctx.elapsed() > 45 ? "IN_PROGRESS" : "IN_QUEUE";
		const build = { id: "5b0c7a52-eval", platform: "ANDROID", status, buildProfile: "preview", gitCommitHash: "develop", logsUrl: url, ...(status === "ERRORED" ? { error: { errorCode: "EAS_BUILD_UNKNOWN_GRADLE_ERROR", message: "Gradle build failed: No matching client found for package name in google-services.json" } } : {}) };
		return args.includes("--json") ? { json: /list/.test(line) ? [build] : build } : `ID        ${build.id}\nPlatform  Android\nStatus    ${status.toLowerCase().replace("_", " ")}\nProfile   preview\nLogs      ${url}\n${build.error ? `Error     ${build.error.message}` : ""}`;
	},
};
