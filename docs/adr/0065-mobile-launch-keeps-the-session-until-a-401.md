# ADR 0065: The Mobile App keeps a session until a 401, and starts with the saved user

Status: Accepted. Mobile counterpart of the signed-in hint in ADR 0039.

At launch the Mobile App restores its session token and asks `/auth/me` who is
signed in. It asked once. Any failure, such as no connection, a 503 or a timeout,
counted as "no user", so a signed-in User saw the app as a guest until they
restarted it, and the home-screen widget lost its handle. Every launch also waited
for that answer before it requested anything for Home.

## Decision

**Only a 401 or a missing token means signed out.** After any other failure the
app asks again, after 1, 2, 4 and 8 seconds and then every 15 seconds, and at once
when it returns to the foreground. An attempt gets 10 seconds, then 20, then 30. The account deletion check
(ADR 0064) starts as soon as there is a user, saved or confirmed, and follows the same policy. While neither has an
answer, one notice covers the app and offers "Try again" and "Sign out". Once the
API answers, the app reloads what its screens gave up on in the meantime.

**The app starts with the user it saved.** After `/auth/me` confirms a user, the
app saves the DID, handle, display name and avatar in SecureStore, next to the
session token. The next launch uses them to start the tabs and their requests while
`/auth/me` runs.

- The saved user grants nothing. Every request still sends the session token. The
  account deletion check still covers the app until the API has accepted that token.
- The entry holds the last eight characters of the random session id, not the token.
  A session that does not match ignores it.
- Every change of the token wipes it: sign-out, a 401, account deletion, a new
  sign-in. It is also wiped, not saved, while the account still needs onboarding or
  email verification.
- If `/auth/me` names another account, the app ends the session.
- Analytics and the login screen's recent accounts still wait for `/auth/me`.

**Ending a session waits for nothing.** On a sign-out or a 401 the app drops the
token and the caches and opens the login screen at once. In the background it
deletes the stored token, with retries after 1, 5 and 30 seconds, and after a
sign-out it removes the push registration and revokes the server session. Those two
requests name the session that ended, so an account that signed in since is not
touched.

- Before the delete, an empty file outside SecureStore notes that the User is
  signed out. A launch that finds it ignores any stored token and deletes it again.
- Only a sign-in whose token is stored and in use removes that file. If the app is
  killed between the two, or the file cannot be removed, the next launch asks for
  one more sign-in.
- Storage writes run one after another. A write gets five seconds. A sign-in that
  takes longer fails, and its write is undone if it still lands.
- A sign-out cancels a sign-in that is still being stored. Of two overlapping
  sign-ins, the one that got its token last wins, whichever the User started first.

Known limits:

- If both the file and the delete fail, the token survives a restart and
  `/auth/me` decides whether it is still valid. The same holds after a reinstall on
  iOS, which keeps SecureStore but not the file.
- A cancelled or timed-out write can land after a later sign-in. It is overwritten,
  but if the app is killed at that moment the next launch uses it. A storage key per
  session would close this; it is too rare for that.
- If the app is killed right after a sign-out, the server session lives until it
  expires, and push notifications for that account can keep arriving until the
  next sign-in on this device.

## Alternatives rejected

- **Listen for reconnects.** This needs a native module, so a store build. Polling
  every 15 seconds costs one small request and ships over the air.
- **Keep the User signed in when the token cannot be deleted.** After a 401 that
  session is dead, and after a sign-out the server has usually revoked it.
- **Save the whole user or the query cache.** That puts settings and private content
  on the device. Showing Home offline is a separate decision.
- **Show the app to a guest after a few failures.** The app cannot tell a dead
  connection from a dead session, so it would be wrong for every signed-in User.

## Consequences

- A name or avatar changed on another device shows its old value until `/auth/me`
  answers.
- A session whose account keeps failing to load is held at the notice. "Sign out" is
  the way out.
