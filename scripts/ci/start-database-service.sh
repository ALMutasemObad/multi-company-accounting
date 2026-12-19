#!/usr/bin/env bash
# Start the CI test database with bounded retries around the image pull.
#
# GitHub Actions service containers are pulled by the runner before any
# step runs, with only a short built-in retry. On 2026-12-16 a transient
# Docker Hub pull failure failed every CI job in "Initialize containers"
# before any test ran. Starting the database from a step instead lets us
# retry the pull with backoff and fail with a clear message.
#
# Usage: start-database-service.sh <image> <container-name> <health-command>
# The health command runs inside the container (via docker exec) until it
# succeeds or the readiness deadline passes. No test is skipped: any
# failure here fails the job.
set -euo pipefail

image="${1:?usage: start-database-service.sh <image> <container-name> <health-command>}"
container="${2:?usage: start-database-service.sh <image> <container-name> <health-command>}"
health_command="${3:?usage: start-database-service.sh <image> <container-name> <health-command>}"

pull_attempts="${CI_DB_PULL_ATTEMPTS:-5}"
ready_timeout_seconds="${CI_DB_READY_TIMEOUT_SECONDS:-150}"

pull_ok=0
delay=5
for attempt in $(seq 1 "$pull_attempts"); do
  echo "Pulling database image (attempt ${attempt}/${pull_attempts}): ${image}"
  if docker pull "$image"; then
    pull_ok=1
    break
  fi
  echo "::warning::Database image pull failed (attempt ${attempt}/${pull_attempts}): ${image}"
  if [ "$attempt" -lt "$pull_attempts" ]; then
    echo "Retrying in ${delay}s..."
    sleep "$delay"
    delay=$((delay * 2))
  fi
done

if [ "$pull_ok" -ne 1 ]; then
  echo "::error::Could not pull database image after ${pull_attempts} attempts: ${image}. This is a registry/network failure, not a test failure; re-run the job."
  exit 1
fi

docker rm --force "$container" >/dev/null 2>&1 || true
docker run --detach \
  --name "$container" \
  --env MYSQL_DATABASE=test_mcap_finance \
  --env MYSQL_USER=mcap_test \
  --env MYSQL_PASSWORD=test_database_password \
  --env MYSQL_ROOT_PASSWORD=test_root_password \
  --publish 3306:3306 \
  "$image" >/dev/null

echo "Waiting up to ${ready_timeout_seconds}s for database readiness: ${container}"
deadline=$((SECONDS + ready_timeout_seconds))
until docker exec "$container" sh -c "$health_command" >/dev/null 2>&1; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::Database did not become ready within ${ready_timeout_seconds}s: ${container} (${image}). Last container logs:"
    docker logs --tail 50 "$container" || true
    exit 1
  fi
  sleep 2
done

echo "Database is ready: ${container} (${image})"
