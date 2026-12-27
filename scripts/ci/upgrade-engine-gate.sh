#!/usr/bin/env bash
# Run the production-upgrade gate against one pinned engine and baseline.
#
# CI calls this once per engine inside a single runner instead of starting one
# runner per engine. Every call gets a brand-new database container and its own
# evidence and temporary directories, so no state crosses engines.
#
# Usage: upgrade-engine-gate.sh <engine-slug> <image> <expected-version> <health-command>
# The baseline comes from PRODUCTION_BASELINE_{COMMIT,MIGRATION_COUNT,MODE}.
set -Eeuo pipefail

usage="usage: upgrade-engine-gate.sh <engine-slug> <image> <expected-version> <health-command>"
engine_slug="${1:?$usage}"
image="${2:?$usage}"
expected_version="${3:?$usage}"
health_command="${4:?$usage}"
[[ "$engine_slug" =~ ^[a-z]+-[0-9]+(\.[0-9]+)+$ ]] || { echo "Unsafe engine slug" >&2; exit 1; }

: "${RUNNER_TEMP:?RUNNER_TEMP is required}"
: "${R2_DB_GATE_ARTIFACT_DIR:?R2_DB_GATE_ARTIFACT_DIR is required}"
: "${PRODUCTION_BASELINE_COMMIT:?PRODUCTION_BASELINE_COMMIT is required}"
: "${PRODUCTION_BASELINE_MIGRATION_COUNT:?PRODUCTION_BASELINE_MIGRATION_COUNT is required}"
: "${PRODUCTION_BASELINE_MODE:?PRODUCTION_BASELINE_MODE is required}"
workspace=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$workspace"

export R2_DB_GATE_ARTIFACT_DIR="$R2_DB_GATE_ARTIFACT_DIR/$engine_slug"
export EXPECTED_DATABASE_VERSION_PREFIX="$expected_version"
export TMPDIR="$RUNNER_TEMP/tmp-$engine_slug"
mkdir -p "$TMPDIR"

phase="startup"
begin() {
  phase=$1
  printf '::group::%s: %s\n' "$engine_slug" "$phase"
}
finish() {
  local status=$?
  trap - EXIT
  printf '::endgroup::\n'
  if [[ "$status" -ne 0 ]]; then
    printf '::error title=%s upgrade gate failed::Failed during: %s\n' "$engine_slug" "$phase"
  fi
  exit "$status"
}
trap finish EXIT

begin "Start test database (retried image pull)"
bash scripts/ci/start-database-service.sh "$image" database "$health_command"

begin "Verify the upgrade database engine"
npm run database:verify-engine -w @mcap/api

begin "Upgrade the populated production baseline and prove old-application compatibility"
# The upgrade script publishes its sentinel through GITHUB_ENV. Give it a
# private file so one engine's sentinel can never reach the next engine.
sentinel_environment="$TMPDIR/upgrade-sentinel.env"
: > "$sentinel_environment"
GITHUB_ENV="$sentinel_environment" bash scripts/ci/database-upgrade-compatibility.sh
R2_UPGRADE_SENTINEL_ITEM_ID=$(sed -n 's/^R2_UPGRADE_SENTINEL_ITEM_ID=//p' "$sentinel_environment")
[[ "$R2_UPGRADE_SENTINEL_ITEM_ID" =~ ^[1-9][0-9]*$ ]] \
  || { echo "The upgrade did not publish exactly one R2 sentinel" >&2; exit 1; }
export R2_UPGRADE_SENTINEL_ITEM_ID

begin "Seed current deterministic fixtures after the upgrade"
npm run prisma:seed -w @mcap/api
npm run prisma:seed:demo -w @mcap/api

begin "Test the candidate API on the upgraded production baseline"
npm run test:db -w @mcap/api
