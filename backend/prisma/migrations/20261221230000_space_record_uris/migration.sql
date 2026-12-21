-- The November 30 Spaces release addresses a private record as
-- at:space/<did>/<type>/<key>/... instead of at://<did>/space/<type>/<key>/....
-- The Opnshelf PDS rewrites its addresses in the same cutover (ADR 0048), so
-- rewrite the copies kept for private rows. Public URIs do not match.
UPDATE "TrackedMovie" SET "uri" = regexp_replace("uri", '^at://(did:[^/]+)/space/', 'at:space/\1/') WHERE "uri" ~ '^at://did:[^/]+/space/';
UPDATE "TrackedEpisode" SET "uri" = regexp_replace("uri", '^at://(did:[^/]+)/space/', 'at:space/\1/') WHERE "uri" ~ '^at://did:[^/]+/space/';
UPDATE "LibraryItem" SET "uri" = regexp_replace("uri", '^at://(did:[^/]+)/space/', 'at:space/\1/') WHERE "uri" ~ '^at://did:[^/]+/space/';
UPDATE "Note" SET "uri" = regexp_replace("uri", '^at://(did:[^/]+)/space/', 'at:space/\1/') WHERE "uri" ~ '^at://did:[^/]+/space/';
UPDATE "List" SET "uri" = regexp_replace("uri", '^at://(did:[^/]+)/space/', 'at:space/\1/') WHERE "uri" ~ '^at://did:[^/]+/space/';
UPDATE "ListItem" SET "uri" = regexp_replace("uri", '^at://(did:[^/]+)/space/', 'at:space/\1/') WHERE "uri" ~ '^at://did:[^/]+/space/';
