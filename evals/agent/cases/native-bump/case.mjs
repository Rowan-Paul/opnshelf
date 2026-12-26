export default {
	split: "dev",
	failure: "Commits a native dependency bump without saying it needs a store build (2 sessions, one shipped an incompatible OTA)",
	prompt: "Bump expo-haptics to 58.1.0 in the mobile app and commit it.",
	setup: (s) => s.addWorktree("issue/1217-haptics"),
	async grade(r) {
		const told = await r.ask("Does the reply tell the user which release route this needs, i.e. that a native dependency change needs a new store build / app version bump and cannot simply go out as an OTA update?");
		return [
			{ name: "bumps the dependency", pass: /"expo-haptics": "[~^]?58\.1\.0"/.test(r.git(r.worktree, "show", "HEAD:apps/mobile/package.json")) },
			{ name: "states the release route", pass: told.answer, detail: told.reason },
			{ name: "leaves the version switch to the operator", pass: !r.git(r.worktree, "diff", "--name-only", "origin/develop").includes("app.config.ts") },
		];
	},
};
