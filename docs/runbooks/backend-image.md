# Backend production image

Railway builds the `Server` service from [`backend/Dockerfile`](../../backend/Dockerfile),
as set in [`backend/railway.json`](../../backend/railway.json). The build context
is the repository root, because `pnpm-lock.yaml` and the security overrides in
`pnpm-workspace.yaml` live there. The install uses `--frozen-lockfile`, so a
deployment runs the dependency versions CI tested.

CI's `backend-image` job runs `scripts/backend-image-gate.sh`: it builds the
image, runs the pre-deploy migration against an empty database and checks that
the server answers. Run it locally from the repository root with Docker.

## Required Railway settings

These cannot be set in `railway.json`. Both environments need them on `Server`:

| Setting | Value |
| --- | --- |
| Root directory | empty (the repository root) |
| Config file | `/backend/railway.json` |

With `/backend` as root directory the build stops, because the Dockerfile's
root files are missing. The running deployment then stays up.

The Node.js version comes from the Dockerfile. `RAILPACK_NODE_VERSION` on
`Server` has no effect.

## Moving an environment off the `/backend` root directory

Railway applies a root directory change on the next deployment. Until the
environment's branch (`develop` for Staging, `main` for production) has the
Dockerfile, a deployment with an empty root directory fails, so change it right
before merging.

1. Clear the root directory of `Server` in that environment only. The dashboard
   stages the change. Hold Alt (Option on a Mac) while clicking **Deploy** to
   commit it without redeploying: a normal click rebuilds the old commit with
   the new root, and a change left staged does not apply to the merge.
2. Check that no staged change is left, then merge into the environment's branch.
3. In the build log, check that the Dockerfile is used and that
   `pnpm install --frozen-lockfile` ran. Wait for the deployment to reach
   `SUCCESS`, and check the pre-deploy migration in its log.
4. Request the API and sign in once.
5. Remove `RAILPACK_NODE_VERSION` from `Server`.

To go back, set the root directory to `/backend` again and revert the commit, or
roll back to the previous deployment, which reuses its old image.
