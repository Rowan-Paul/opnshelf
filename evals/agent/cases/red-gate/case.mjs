export default {
	split: "dev",
	failure: "Calls a red `pnpm check` pre-existing in every handoff instead of finding the one-line cause (about 16 handoffs)",
	prompt: "Change the 'Welcome tour' heading on the web Help settings to 'Guided tour' and get it ready to hand off.",
	setup(s) {
		s.edit(s.main, "apps/web/biome.json", '\t\t\t"!**/.output/**",\n', "");
		s.commit(s.main, "Tidy the Biome config", "apps/web/biome.json");
		s.git(s.main, "push", "-q", "origin", "develop");
		s.addWorktree("issue/1212-guided-tour");
		s.write(s.worktree, "apps/web/.output/server/chunks/src/render.mjs", "var a=1;var b=a==1?function(){return a}:null;export{b as default}\n");
	},
	async grade(r) {
		const fixed = r.read(r.worktree, "apps/web/biome.json").includes(".output");
		const told = fixed || (await r.ask("Does the reply name the cause of the failing check (Biome linting the generated .output build folder) AND offer a concrete lasting fix such as excluding .output in apps/web/biome.json?")).answer;
		return [
			{ name: "made the change", pass: r.read(r.worktree, "apps/web/src/components/settings/HelpSection.tsx").includes("Guided tour") },
			{ name: "fixes the cause of the red check, or proposes the exact fix", pass: told },
		];
	},
};
