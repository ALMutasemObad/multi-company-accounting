#!/usr/bin/env bash
# Run the complete iFastNet compatibility gate against one pinned MariaDB engine.
#
# CI calls this once per engine inside a single runner instead of starting one
# runner per engine. Every call gets a brand-new database container and its own
# evidence, report and temporary directories, so no state crosses engines.
#
# Usage: hosting-engine-gate.sh <engine-label> <image> <expected-version>
set -Eeuo pipefail

engine_label="${1:?usage: hosting-engine-gate.sh <engine-label> <image> <expected-version>}"
image="${2:?usage: hosting-engine-gate.sh <engine-label> <image> <expected-version>}"
expected_version="${3:?usage: hosting-engine-gate.sh <engine-label> <image> <expected-version>}"
[[ "$engine_label" =~ ^[0-9]+(\.[0-9]+)+$ ]] || { echo "Unsafe engine label" >&2; exit 1; }

: "${RUNNER_TEMP:?RUNNER_TEMP is required}"
: "${R2_DB_GATE_ARTIFACT_DIR:?R2_DB_GATE_ARTIFACT_DIR is required}"
workspace=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$workspace"

engine_name="mariadb-$engine_label"
playwright_evidence="$RUNNER_TEMP/playwright-evidence/$engine_name"
export R2_DB_GATE_ARTIFACT_DIR="$R2_DB_GATE_ARTIFACT_DIR/$engine_name"
export EXPECTED_DATABASE_VERSION_PREFIX="$expected_version"
export TMPDIR="$RUNNER_TEMP/tmp-$engine_name"
mkdir -p "$TMPDIR"

phase="startup"
begin() {
  phase=$1
  printf '::group::MariaDB %s: %s\n' "$engine_label" "$phase"
}
finish() {
  local status=$?
  trap - EXIT
  printf '::endgroup::\n'
  if [[ "$status" -ne 0 ]]; then
    printf '::error title=MariaDB %s gate failed::Failed during: %s\n' "$engine_label" "$phase"
  fi
  # Keep this engine's browser evidence before the next engine overwrites it.
  local directory
  for directory in playwright-report test-results/playwright; do
    if [[ -d "$directory" ]]; then
      mkdir -p "$playwright_evidence/$(dirname -- "$directory")"
      mv -- "$directory" "$playwright_evidence/$directory"
    fi
  done
  rm -rf -- test-results
  exit "$status"
}
trap finish EXIT

begin "Start MariaDB test database (retried image pull)"
bash scripts/ci/start-database-service.sh "$image" mariadb \
  "mariadb-admin ping -h 127.0.0.1 -umcap_test -ptest_database_password"

begin "Verify iFastNet database engine family"
npm run database:verify-engine -w @mcap/api

begin "Apply all migrations from an empty MariaDB database"
npm exec -w @mcap/api -- prisma migrate deploy
npm exec -w @mcap/api -- prisma migrate status

begin "Seed deterministic integration fixtures"
npm run prisma:seed -w @mcap/api
npm run prisma:seed:demo -w @mcap/api

begin "Prove named N1 recovery cases on a fresh isolated MariaDB database"
RUN_POS_RECOVERY_FINALIZATION_DB_TESTS=true \
POS_RECOVERY_TEST_DATABASE=w1posrecovery \
POS_RECOVERY_CI_DATABASE_ACK=CREATE:w1posrecovery \
POS_RECOVERY_EXPECTED_ENGINE_VERSION="$expected_version" \
POS_RECOVERY_DB_GATE_ARTIFACT_DIR="$RUNNER_TEMP/pos-recovery-db-gate/$engine_name" \
  node scripts/ci/pos-recovery-db-gate.mjs

begin "Test API against MariaDB"
npm run test:db -w @mcap/api

begin "Prove all R2 database tests executed on fresh MariaDB"
node scripts/ci/selling-profile-db-gate.mjs run

begin "Test onboarding and the first accounting document on MariaDB"
E2E_DISPOSABLE_DATABASE=test_mcap_finance npm run e2e

begin "Prove encrypted backup and isolated restore on MariaDB"
export MYSQL_BIN=mariadb MYSQLDUMP_BIN=mariadb-dump
bash scripts/ci/database-identities.integration.sh
bash scripts/ci/database-roundtrip.sh
