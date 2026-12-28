import {
	getHttpStatus,
	retryTransientFailures,
	usersControllerGetPublicProfileOptions,
	yearInReviewControllerGetYearInReviewHoursOptions,
	yearInReviewControllerGetYearInReviewOptions,
	yearInReviewSummary,
	yearOnOpnshelfControllerGetYearOnOpnshelfOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import {
	createFileRoute,
	isRedirect,
	Link,
	notFound,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ContentState } from "#/components/ContentState";
import { PrivateNotice } from "#/components/profile/PrivateNotice";
import {
	YearInReview,
	YearInReviewSkeleton,
} from "#/components/profile/YearInReview";
import { useAuth } from "#/lib/auth-context";
import { redirectDidLink } from "#/lib/did-link";
import { getPageMeta, getSharingImageUrl } from "#/lib/media-meta";
import { reportIncompleteRender } from "#/lib/ssr-outage";

export const Route = createFileRoute("/profile/$handle_/year/$year")({
	loader: async ({ context, params, location }) => {
		if (!/^\d{4}$/.test(params.year)) throw notFound();
		try {
			// fetchQuery, unlike ensureQueryData, asks again once the cache is stale.
			// Otherwise the head keeps the counts of a year that has become private.
			const profile = await context.queryClient.fetchQuery(
				usersControllerGetPublicProfileOptions({
					path: { handle: params.handle },
				}),
			);
			redirectDidLink(params.handle, profile.handle, location);
			// Public Watches read the same for everyone, so SSR can render them for
			// link previews. A private year is left to the owner's browser.
			const [review] = await Promise.all([
				profile.watchesPublic
					? context.queryClient
							.fetchQuery(
								yearInReviewControllerGetYearInReviewOptions({
									path: { userDid: profile.did, year: Number(params.year) },
								}),
							)
							.catch((error: unknown) => {
								reportIncompleteRender(error);
								return null;
							})
					: null,
				context.queryClient.prefetchQuery(
					yearOnOpnshelfControllerGetYearOnOpnshelfOptions({
						path: { year: Number(params.year) },
					}),
				),
			]);
			return { profile, review };
		} catch (error) {
			if (isRedirect(error)) throw error;
			if (getHttpStatus(error) === 404) throw notFound();
			reportIncompleteRender(error);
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
	const { user, userSettings, isLoading: isAuthLoading } = useAuth();
	const { data: profile, isError: isProfileError } = useQuery({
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
	const { data: hours } = useQuery({
		...yearInReviewControllerGetYearInReviewHoursOptions({
			path: { userDid: profile?.did ?? "", year: Number(year) },
		}),
		enabled: isOwner,
		retry: retryTransientFailures,
	});
	const { data: everyone } = useQuery({
		...yearOnOpnshelfControllerGetYearOnOpnshelfOptions({
			path: { year: Number(year) },
		}),
		retry: retryTransientFailures,
	});

	// Until the session check settles, a private year may still be the reader's own.
	if (profile && !canRead && isAuthLoading)
		return <YearInReviewSkeleton year={Number(year)} />;
	// A 403 wins over the copy read before the owner made their Watches private.
	if ((profile && !canRead) || getHttpStatus(error) === 403)
		return (
			<Notice handle={handle}>
				<PrivateNotice message="Watches are private." />
			</Notice>
		);
	if (review && profile)
		return (
			<YearInReview
				// The opening plays again for another year.
				key={review.year}
				review={review}
				owner={profile}
				everyone={everyone}
				hours={isOwner ? hours : undefined}
				timeFormat={userSettings?.timeFormat}
				isOwner={isOwner}
				canShare={profile.watchesPublic === true}
			/>
		);
	if (error || isProfileError)
		return (
			<Notice handle={handle}>
				<ContentState
					variant="error"
					message={
						getHttpStatus(error) === 404
							? `There is no ${year} in Review.`
							: "Couldn't load this Year in Review. Please try again."
					}
				/>
			</Notice>
		);
	return <YearInReviewSkeleton year={Number(year)} />;
}

/** The page stands on its own, so a dead end needs its own way back. */
function Notice({ handle, children }: { handle: string; children: ReactNode }) {
	return (
		<div className="container-app space-y-4 py-10">
			{children}
			<Link
				to="/profile/$handle"
				params={{ handle }}
				className="btn btn-secondary"
			>
				Go to @{handle}
			</Link>
		</div>
	);
}
