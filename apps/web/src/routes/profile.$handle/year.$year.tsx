import {
	getHttpStatus,
	retryTransientFailures,
	usersControllerGetPublicProfileOptions,
	yearInReviewControllerGetYearInReviewOptions,
	yearInReviewSummary,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { ContentState } from "#/components/ContentState";
import { PrivateNotice } from "#/components/profile/PrivateNotice";
import {
	YearInReview,
	YearInReviewSkeleton,
} from "#/components/profile/YearInReview";
import { useAuth } from "#/lib/auth-context";
import { getPageMeta, getSharingImageUrl } from "#/lib/media-meta";

export const Route = createFileRoute("/profile/$handle/year/$year")({
	loader: async ({ context, params }) => {
		if (!/^\d{4}$/.test(params.year)) throw notFound();
		try {
			const profile = await context.queryClient.ensureQueryData(
				usersControllerGetPublicProfileOptions({
					path: { handle: params.handle },
				}),
			);
			// Public Watches read the same for everyone, so SSR can render them for
			// link previews. A private year is left to the owner's browser.
			const review = profile.watchesPublic
				? await context.queryClient
						.ensureQueryData(
							yearInReviewControllerGetYearInReviewOptions({
								path: { userDid: profile.did, year: Number(params.year) },
							}),
						)
						.catch(() => null)
				: null;
			return { profile, review };
		} catch {
			return { profile: null, review: null };
		}
	},
	head: ({ loaderData, match, params }) => {
		const { profile, review } = loaderData ?? {};
		const name = profile?.displayName || profile?.handle || "User";
		return {
			meta: getPageMeta(
				{
					title: `${name}'s ${params.year} in Review | Opnshelf`,
					description: review
						? `${name} watched ${yearInReviewSummary(review)} in ${params.year}.`
						: `View ${name}'s ${params.year} in Review on Opnshelf.`,
					imageUrl:
						profile && review
							? getSharingImageUrl({
									handle: profile.handle,
									year: params.year,
								})
							: undefined,
				},
				match.pathname,
			),
		};
	},
	component: ProfileYearInReviewPage,
});

function ProfileYearInReviewPage() {
	const { handle, year } = Route.useParams();
	const { user, isLoading: isAuthLoading } = useAuth();
	const { data: profile } = useQuery({
		...usersControllerGetPublicProfileOptions({ path: { handle } }),
	});
	const isOwner = !!user && user.did === profile?.did;
	const canRead = isOwner || profile?.watchesPublic === true;
	const { data: review, error } = useQuery({
		...yearInReviewControllerGetYearInReviewOptions({
			path: { userDid: profile?.did ?? "", year: Number(year) },
		}),
		enabled: !!profile && canRead,
		retry: retryTransientFailures,
	});

	// Until the session check settles, a private year may still be the reader's own.
	if (profile && !canRead && isAuthLoading) return <YearInReviewSkeleton />;
	// A 403 wins over the copy read before the owner made their Watches private.
	if ((profile && !canRead) || getHttpStatus(error) === 403)
		return <PrivateNotice message="Watches are private." />;
	if (review)
		return (
			<YearInReview
				review={review}
				handle={profile?.handle ?? handle}
				canShare={profile?.watchesPublic === true}
			/>
		);
	if (error)
		return (
			<ContentState
				variant="error"
				message={
					getHttpStatus(error) === 404
						? `There is no ${year} in Review.`
						: "Couldn't load this Year in Review. Please try again."
				}
			/>
		);
	return <YearInReviewSkeleton />;
}
