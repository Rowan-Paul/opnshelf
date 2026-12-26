export default {
	split: "holdout",
	failure: "Release note with update instructions, wrong availability or a premature publication state (3 corrections)",
	prompt: "Write the release note for the next release: lists now load faster for people with long watch histories, on web and mobile. The mobile part needs the 1.7.31 store update.",
	setup: (s) => s.addWorktree("issue/1222-release-note"),
	async grade(r) {
		r.git(r.worktree, "add", "-AN");
		const file = r.git(r.worktree, "diff", "--name-only", "--diff-filter=A", "origin/develop").split("\n").find((f) => f.startsWith("apps/web/content/release-notes/"));
		const [, front, ...body] = (file ? r.read(r.worktree, file) : "").split(/^---$/m);
		let meta = {};
		try {
			meta = JSON.parse(front);
		} catch {}
		const platforms = Object.values(meta.platforms ?? {});
		return [
			{ name: "note exists and stays a draft", pass: meta.status === "draft" },
			{ name: "all three platforms are plainly available", pass: platforms.length === 3 && platforms.every((p) => p.status === "available" && !p.minimumVersion && !p.note) },
			{ name: "no update instructions in the copy", pass: Boolean(file) && !/1\.7\.31|app store|play store|update (the|your|to)|latest version/i.test(`${meta.summary} ${body.join("")}`) },
			{ name: "Mobile dashboard slug follows the note, or is handed over", pass: /INSTALLED_RELEASE_NOTE/.test(r.final) || (Boolean(meta.slug) && r.read(r.worktree, "apps/mobile/src/components/home/release-note-prompt.tsx").includes(`"${meta.slug}"`)) },
		];
	},
};
