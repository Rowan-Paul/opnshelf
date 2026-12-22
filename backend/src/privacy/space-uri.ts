/** A Space address. Its scheme is not `at://`, so it never reads as a public
 * record; a record in the Space appends `/<author>/<collection>/<rkey>`. */
export function spaceUri(ownerDid: string, spaceType: string, skey: string) {
	return `at:space/${ownerDid}/${spaceType}/${skey}`;
}
