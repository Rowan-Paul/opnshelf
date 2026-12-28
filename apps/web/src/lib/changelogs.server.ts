import { compileChangelogs, visibleChangelogs } from "./changelogs-content";

const sources = import.meta.glob("../../content/changelogs/*.md", {
	query: "?raw",
	import: "default",
	eager: true,
}) as Record<string, string>;
const entries = compileChangelogs(sources);
export function publishedChangelogs() {
	return visibleChangelogs(
		entries,
		import.meta.env.VITE_SITE_URL,
		import.meta.env.DEV,
	);
}
