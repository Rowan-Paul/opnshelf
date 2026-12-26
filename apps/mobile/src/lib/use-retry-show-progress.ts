import { useQueryClient } from "@tanstack/react-query";

/** Reads a show's progress again, along with the shows it was batched with. */
export function useRetryShowProgress(showId: string) {
	const queryClient = useQueryClient();
	return () =>
		void queryClient.refetchQueries({
			type: "active",
			predicate: ({ queryKey }) => {
				const key = queryKey[0] as {
					_id?: string;
					query?: { showIds?: string[] };
				};
				return (
					key?._id === "showsControllerGetShowProgress" &&
					!!key.query?.showIds?.includes(showId)
				);
			},
		});
}
