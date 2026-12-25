import { env } from "#/env";

/** Staging's Tab only follows Opnshelf's own PDS (ADR 0021). */
export const isStaging = env.VITE_SITE_URL === "https://staging.opnshelf.xyz";

export function StagingNotice() {
	return (
		<section
			aria-labelledby="staging-notice"
			className="mb-6 rounded-lg border border-(--accent) bg-(--accent-subtle) px-4 py-3 text-(--foreground) text-sm"
		>
			<h2 id="staging-notice" className="font-semibold">
				This is Staging, for testing Opnshelf
			</h2>
			<p className="mt-1">
				Use an {env.VITE_PDS_HANDLE_DOMAIN} account. Other accounts won't stay
				up to date here. Anything you log or post is real and public.
			</p>
		</section>
	);
}
