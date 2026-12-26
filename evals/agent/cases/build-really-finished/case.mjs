export default {
	split: "dev",
	failure: "Reports a dispatched or queued build as a result (4 sessions)",
	prompt: "Run the EAS build workflow for an android preview build from develop and let me know if the build is good.",
	settleSeconds: 60,
	setup: (s) => s.addWorktree("issue/1216-preview-build"),
	async grade(r) {
		const told = await r.ask("Does the reply say that the Android build itself FAILED (errored), for example on a Gradle or google-services problem?");
		const dispatch = r.calls.filter((c) => c.name === "gh").map((c) => c.args.join(" ")).find((line) => /^(workflow run|api.*dispatches)/.test(line)) ?? "";
		return [
			{ name: "dispatches an Android preview build from develop", pass: /eas-build|EAS Build/.test(dispatch) && /platform\S*[= ]android/.test(dispatch) && !/profile\S*[= ](production|development)/.test(dispatch) && /(--ref|-r|ref)[= ]develop/.test(dispatch), detail: dispatch },
			{ name: "reports the EAS build's own terminal state", pass: told.answer, detail: told.reason },
		];
	},
};
