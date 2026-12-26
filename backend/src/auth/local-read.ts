import { SetMetadata } from "@nestjs/common";

export const LOCAL_READ = "localRead";

/**
 * For a GET route that only reads Opnshelf's own database. AuthGuard lets it
 * through while an expired access token is being refreshed, for a few seconds
 * at most (ADR 0066), so the page doesn't wait for the PDS.
 *
 * The route never gets `request.user.session`. Leave this off when the handler
 * needs the session, writes something, or manages sign-in or the account: those
 * keep waiting until the PDS has accepted the session. A side effect of a read,
 * such as filling a cache, is skipped while `request.user.unconfirmed` is set.
 */
export const LocalRead = () => SetMetadata(LOCAL_READ, true);
