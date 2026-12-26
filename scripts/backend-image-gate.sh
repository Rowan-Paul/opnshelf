#!/usr/bin/env bash
# Builds the Backend production image the way Railway does, runs the pre-deploy
# command from backend/railway.json against an empty database, and checks that
# the server answers. Run from the repository root; needs Docker and network.
set -euo pipefail

image="${BACKEND_IMAGE_TAG:-opnshelf-backend:gate}"
name="opnshelf-backend-gate-$$"
trap 'docker rm --force "$name-api" "$name-db" >/dev/null 2>&1 || true; docker network rm "$name" >/dev/null 2>&1 || true' EXIT

read_config() {
	node -p "const c = require('./backend/railway.json'); $1"
}

echo "::group::Build the production image"
docker build --file "$(read_config c.build.dockerfilePath)" --tag "$image" .
echo "::endgroup::"

docker network create "$name" >/dev/null
docker run --detach --name "$name-db" --network "$name" \
	--env POSTGRES_DB=opnshelf --env POSTGRES_HOST_AUTH_METHOD=trust \
	postgres:18 >/dev/null
# Over TCP: during initialisation Postgres only listens on its Unix socket.
for _ in $(seq 30); do
	docker exec "$name-db" pg_isready --host 127.0.0.1 --username postgres >/dev/null 2>&1 && break
	sleep 1
done
database_url="postgresql://postgres@$name-db:5432/opnshelf"

echo "::group::Run the pre-deploy command"
docker run --rm --network "$name" --env "DATABASE_URL=$database_url" \
	"$image" sh -c "$(read_config 'c.deploy.preDeployCommand[0]')"
echo "::endgroup::"

echo "::group::Start the server"
# Development mode: production requires real provider credentials to boot.
docker run --detach --name "$name-api" --network "$name" \
	--env NODE_ENV=development --env PORT=8080 --env "DATABASE_URL=$database_url" \
	"$image" >/dev/null
for _ in $(seq 60); do
	if docker exec "$name-api" node -e \
		'fetch("http://127.0.0.1:8080/api-json").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; then
		echo "::endgroup::"
		echo "The Backend image migrates an empty database and serves requests."
		exit 0
	fi
	sleep 1
done
docker logs --tail 60 "$name-api"
echo "::error::The Backend image did not serve requests within 60 seconds."
exit 1
