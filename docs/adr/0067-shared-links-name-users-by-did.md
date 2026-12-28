# ADR 0067: Shared links name Users by DID

Status: accepted; implemented for issue #989.

## Context

Profile, List, Review, Achievement and Year in Review links carried the User's
handle. A User can change their handle outside Opnshelf, and every link shared
before that stopped working. If someone else takes the old handle, the link
opens the wrong User. The DID never changes.

## Decision

Links that Opnshelf makes to be shared carry the DID: the share actions on both
clients, the `reviewUrl` and `canonicalUrl` the API returns, and the link in a
Review's Bluesky Cross-post. The URL shapes of ADR 0023 stay the same; the DID
takes the place of the handle, with its colons unescaped.

Every public endpoint that takes a handle in its path also takes a DID.

The Web App redirects a DID link to the same page under the current handle, so
the address bar, page text and navigation keep the name people recognise. The
Mobile App opens the page as is; it has no address bar.

A shared Review link is the media page plus `?review=`. The Web App opens the
Review in a dialog over that page. The Mobile App opens it as its own screen on
top, so Back returns to the title.

Links inside the clients keep using handles. The Year in Review image also
prints the handle, because people read and type it.

## Consequences

- Links shared before this decision still hold a handle and still break when it
  changes. Redirecting old handles would need a history of them, and a handle
  can move to another User.
- A URL copied from the Web App's address bar holds the handle, so it is not
  permanent. The Share action is.
- A List link still breaks when its List is renamed, because the slug changes.
- The API must be deployed before a client that shares DID links.
