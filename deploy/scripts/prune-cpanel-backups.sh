#!/usr/bin/env bash
# Report, and optionally remove, old pre-deployment backup pairs on the Staging host.
#
# Every deployment leaves an encrypted database + media pair in the backup directory, and only the manual
# offsite workflow ever removed old ones, so they pile up against the hosting disk quota.
#
# Usage: prune-cpanel-backups.sh <list|apply> <backup-directory> <keep-count> <keep-days> <pair-verifier.mjs> <node>
#
# A pair is removed only when all of these hold:
#   - it is not among the newest <keep-count> pairs,
#   - it is older than <keep-days> days,
#   - the verifier confirms its manifest and all four members, so only complete, untouched pairs go.
# Everything else stays: incomplete pairs, loose files, payroll key backups and anything not named like a pair.
# "list" changes nothing and prints what "apply" would remove. Output holds counts, sizes and dates only.
set -Eeuo pipefail
umask 077

fail() { printf 'mcap-backup-prune: %s\n' "$*" >&2; exit 1; }
log() { printf 'mcap-backup-prune: %s\n' "$*"; }

[[ $# -eq 6 ]] || fail "usage: prune-cpanel-backups.sh <list|apply> <dir> <keep-count> <keep-days> <verifier> <node>"
mode=$1 backup_directory=$2 keep_count=$3 keep_days=$4 verifier=$5 node_bin=$6
[[ "$mode" == list || "$mode" == apply ]] || fail "mode must be list or apply"
[[ "$keep_count" =~ ^[1-9][0-9]*$ ]] || fail "keep-count must be a positive whole number"
[[ "$keep_days" =~ ^[1-9][0-9]*$ ]] || fail "keep-days must be a positive whole number"
[[ "$backup_directory" == /* && "$backup_directory" != / ]] || fail "the backup directory must be an absolute non-root path"
[[ -d "$backup_directory" && ! -L "$backup_directory" ]] || fail "the backup directory is missing or is a link"
[[ "$(readlink -f -- "$backup_directory")" == "$backup_directory" ]] || fail "the backup directory must be canonical"
[[ -f "$verifier" && ! -L "$verifier" ]] || fail "the pair verifier is missing"
[[ -x "$node_bin" ]] || fail "node is not executable"

kib() { du -sk -- "$@" 2>/dev/null | awk '{s+=$1} END {print s+0}'; }
day() { date -u --date="@$1" +%F; }

shopt -s nullglob
# No process substitution: CageFS on the host has no /dev/fd. Here-strings use a temporary file instead.
pairs=()
pair_lines=$(
  for pair_file in "$backup_directory"/mcap-backup-pair-*.json; do
    [[ -f "$pair_file" && ! -L "$pair_file" ]] || continue
    printf '%s %s\n' "$(stat -c '%Y' -- "$pair_file")" "$pair_file"
  done | sort -rn
)
if [[ -n "$pair_lines" ]]; then
  while IFS= read -r line; do pairs+=("${line#* }"); done <<<"$pair_lines"
fi

log "backup directory holds $(kib "$backup_directory") KiB in $(find "$backup_directory" -maxdepth 1 -type f | wc -l) files"
payroll=("$backup_directory"/payroll-keys-*.jwb)
log "payroll key backups: ${#payroll[@]} file(s), $(kib "${payroll[@]}" /dev/null) KiB (never removed here)"
log "backup pairs: ${#pairs[@]}"
[[ ${#pairs[@]} -gt 0 ]] || exit 0
log "newest pair from $(day "$(stat -c '%Y' -- "${pairs[0]}")"), oldest from $(day "$(stat -c '%Y' -- "${pairs[-1]}")")"

cutoff_epoch=$(date -u --date="$keep_days days ago" +%s)
removable=0 removable_kib=0 kept_unverified=0 first_day='' last_day=''
for index in "${!pairs[@]}"; do
  pair_file=${pairs[$index]}
  (( index >= keep_count )) || continue
  modified_epoch=$(stat -c '%Y' -- "$pair_file")
  (( modified_epoch < cutoff_epoch )) || continue
  members=()
  member_lines=$("$node_bin" -e '
      import(process.argv[1]).then(async (m) => {
        const result = await m.verifyBackupPair(process.argv[2]);
        for (const file of result.files) process.stdout.write(`${file}\n`);
      }).catch(() => process.exit(2));
    ' "file://$verifier" "$pair_file") || member_lines=''
  [[ -z "$member_lines" ]] || mapfile -t members <<<"$member_lines"
  if [[ ${#members[@]} -ne 4 ]]; then
    kept_unverified=$((kept_unverified + 1))
    continue
  fi
  paths=()
  for member in "${members[@]}"; do
    [[ "$member" != */* && -f "$backup_directory/$member" && ! -L "$backup_directory/$member" ]] || continue 2
    paths+=("$backup_directory/$member")
  done
  size=$(kib "${paths[@]}" "$pair_file")
  removable=$((removable + 1)) removable_kib=$((removable_kib + size))
  [[ -n "$last_day" ]] || last_day=$(day "$modified_epoch")
  first_day=$(day "$modified_epoch")
  if [[ "$mode" == apply ]]; then
    rm -f -- "${paths[@]}"
    rm -f -- "$pair_file"
  fi
done

verb=$([[ "$mode" == apply ]] && echo removed || echo "would remove")
if (( removable > 0 )); then
  log "$verb $removable verified pair(s), $removable_kib KiB, made between $first_day and $last_day"
else
  log "$verb 0 pairs"
fi
log "kept the newest $keep_count pairs and every pair younger than $keep_days days"
(( kept_unverified == 0 )) || log "kept $kept_unverified old pair(s) that did not verify, for a person to look at"
[[ "$mode" == list ]] || log "backup directory now holds $(kib "$backup_directory") KiB"
