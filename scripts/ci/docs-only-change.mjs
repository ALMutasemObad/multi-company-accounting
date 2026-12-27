// Decide whether a pull request changes documentation only.
//
// Prints true or false, and publishes docs_only to GITHUB_OUTPUT. The answer is
// true only when every change adds or edits a regular Markdown file under docs/.
// Deletions, renames, links, executables and every other path need the full
// gates, because code, tests and the release bundle refer to some documents.
// Any doubt is false or a failure, and CI runs the full gates for both.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Input: `git diff --raw -z --no-renames`, that is ":mode mode sha sha status\0path\0" pairs.
export function isDocsOnly(rawDiff) {
  const fields = rawDiff.split('\0');
  if (fields.pop() !== '' || fields.length === 0 || fields.length % 2 !== 0) return false;
  for (let index = 0; index < fields.length; index += 2) {
    const change = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([AM])$/u.exec(fields[index]);
    if (!change) return false;
    const [, oldMode, newMode, status] = change;
    if (newMode !== '100644' || oldMode !== (status === 'A' ? '000000' : '100644')) return false;
    if (!/^docs\/.+\.md$/u.test(fields[index + 1])) return false;
  }
  return true;
}

export function classify(eventName, git) {
  if (eventName !== 'pull_request') return false;
  // The checked-out pull request ref is a merge commit whose first parent is the base.
  const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ').length - 1;
  if (parents !== 2) return false;
  return isDocsOnly(git(['diff', '--raw', '-z', '--no-renames', '--no-abbrev', 'HEAD^1', 'HEAD']));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const docsOnly = classify(process.env.GITHUB_EVENT_NAME, git);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `docs_only=${docsOnly}\n`);
  console.log(docsOnly);
}
