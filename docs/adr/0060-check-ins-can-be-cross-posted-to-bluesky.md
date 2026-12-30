# ADR 0060: Check-ins can be cross-posted to Bluesky

Status: Accepted. Extends [ADR 0029](0029-review-bluesky-cross-posts-are-independent-posts.md).

Starting a Watching Check-in can also publish one `app.bsky.feed.post` that
names the movie or episode and links to its page (issue #830). It uses the
existing Bluesky Cross-posts connection, so it needs no new permission.

Whether check-ins are posted is one account-wide preference,
`User.blueskyCheckInPosts`, rather than a choice at every check-in: checking in
should stay a single action. It starts as null, meaning the User has not been
asked. The first check-in that could be posted asks **Post check-ins to
Bluesky?**, and nothing is posted without a yes. The answer covers that check-in
and later ones, and can be changed under Bluesky Cross-posts in Settings.
Closing the question without an answer posts nothing and asks again next time.
Mobile uses Opnshelf’s app-rendered dialog rather than the platform alert,
and waits for dismissal before opening the permission explanation. The answer
is sent to `POST /check-ins/:rkey/bluesky-prompt` and saved only while that check-in belongs
to the signed-in account and no other choice has been made, so a question left
open cannot give consent for another account or undo a newer choice.

The question also introduces Cross-posts. A User who has a Bluesky profile but
never connected is asked too. After a yes, the client explains the permission and
starts the usual authorization (ADR 0030). Nothing is saved until it is granted;
the client then saves the yes and posts the check-in that started it. A User who
declines is asked again next time, and a no stops the question for good. Someone
who said yes and later disconnected is not asked to reconnect: disconnecting
keeps the preference, and reconnecting resumes it.

The post is independent, as for Reviews. Finishing, cancelling or replacing the
check-in leaves it in place; Opnshelf does not ask for permission to delete
Bluesky posts.

`POST /check-ins` returns `blueskyPosting` (`ask`, `connect`, `always`, `never`
or `unavailable`), so a client never acts on a stale preference. The client starts
the check-in, then calls `POST /check-ins/:rkey/bluesky-post`.
A slow or failed post therefore never delays or undoes the check-in, and the
same call serves as the retry. The trade-off is that a client that closes
between the two calls posts nothing. The post uses the check-in's record key in
the post collection, so a retry rewrites the post instead of duplicating it. No
pointer is stored, because a check-in is deleted on completion.

Only an active check-in on a Public Shelf without a running Watch Privacy
Migration can be posted, matching who can see check-ins in Opnshelf (ADR 0054).
The server checks this again under the account's Watch write lock, right before
the public write, because preparing the link card takes seconds in which the
check-in can be cancelled or the Shelf made Private. The preference must be on
there too, so it is saved before the first post.
