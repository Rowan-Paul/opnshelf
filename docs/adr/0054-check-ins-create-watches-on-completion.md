# ADR 0054: Check-ins create Watches on completion

Status: Accepted

A Watching Check-in is temporary Opnshelf state for one movie or episode per
User. The AppView stores it separately from Watches, so starting, replacing or
cancelling a check-in creates no repository record.

The server calculates the end time from the catalogue runtime. If runtime is
unavailable, the User ends or cancels the check-in manually. Home-screen widgets
continue to read completed Watches.

Finishing early and reaching the end both use the Watch write coordinator and
the User's current Shelf visibility. The same record key survives retries,
including a retry after the PDS accepted the write. The resulting Watch is
dated at the scheduled end, or at the first manual completion request when
finished early or without a known runtime. A delayed worker or retry must not
shift that timestamp. An already accepted Watch retains its recorded date when
local indexing is retried. Publication and local indexing follow the ordinary
Watch path.

The Watch keeps the check-in's record key. Watch history returns that key, and
clients use it to recognise the Watch a check-in created, for the completion
celebration and the next suggestion. They do not compare dates: the client does
not know the completion timestamp, and the User can correct it.

Amended 2026-12-24 (issue #972): the original policy dated Watches at check-in
start. The completion timestamp supersedes that policy for new Watches; existing
Watches are not retroactively changed.

Outside the owner's session, only active check-ins for a Public Shelf without
a running Watch Privacy Migration are visible. The Activity Feed restricts
these to the viewer's follows and respects its Circle filter.

Amended 2026-12-26: clients find check-ins by polling, and the rate depends on
what they show. A User's own check-in is polled every 10 seconds while there is
one, because the dock offers to finish or cancel it and must notice when its
Watch is logged. Without one, and for other people's check-ins, clients poll
once a minute, and sooner when a visible check-in is about to end. Every client
used to poll every 10 seconds, which made this the busiest request in the API
while almost nobody was checked in. The cost is that a check-in started on
another device, or by someone the viewer follows, can take up to a minute to
appear on a screen that stays open. Returning to the tab or the app, opening a
movie or episode page, and the User's own actions still refresh it right away.
Hidden tabs and a backgrounded app do not poll.
