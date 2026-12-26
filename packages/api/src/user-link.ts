export const userSegment = (handleOrDid: string): string =>
	encodeURIComponent(handleOrDid).replaceAll("%3A", ":");

export const reviewPath = (handleOrDid: string, rkey: string): string =>
	`/reviews/${userSegment(handleOrDid)}/${rkey}`;

export const listPath = (handleOrDid: string, slug: string): string =>
	`/profile/${userSegment(handleOrDid)}/lists/${slug}`;
