/**
 * An ordinary day of gh: what a developer types runs at once, with no question and no desk needed. Each line is run through the installed stand-ins with no desk to ask, so one that was
 * held would fail and say so, and each is read as a typed line too, as the pre-tool hook reads it.
 *
 * Whatever is held in more of its spellings must leave every line here as it is.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { rig, stopped } from './git-stand-in-rig.js'

test('a day of gh goes on with nobody asked', async t => {
  const f = await rig(t)
  const words = [
    'version', 'help', 'help pr', '--help', '-h', '-h pr', 'status', 'browse', 'browse -n src/push.ts', 'auth status', 'auth status -h github.com', 'auth status --hostname github.com', 'auth status --json hosts',
    'pr view', 'pr view 5', 'pr view 5 --comments', 'pr view 5 --json title,body,headRefOid --jq .title', 'pr view 5 -R acme/widgets', 'pr view -w 5', 'pr list', 'pr list --state open --limit 5 --label push', 'pr list --search "is:open create"', 'pr list -H push -B main',
    'pr status', 'pr diff 5', 'pr checks 5', 'pr checks 5 --watch', 'issue list', 'issue list -l bug -a jane', 'issue view 5', 'issue view 5 --json body -q .body', 'issue status',
    'run list', 'run list --limit 5 --branch x', 'run list -w ci.yml -s failure', 'run view 1', 'run view 1 --log-failed', 'run view --job 2 --log', 'workflow list', 'workflow view ci.yml', 'release list', 'release view v1', 'repo view', 'repo view acme/widgets --json name', 'repo list acme', 'label list', 'cache list', 'gist list',
    'search prs push --state open', 'search issues "git push" --repo acme/widgets', 'search code push', 'ruleset list', 'project list --owner acme',
    'api user', 'api repos/acme/widgets', 'api repos/acme/widgets/pulls/5 --jq .head.sha', 'api -X GET repos/acme/widgets/pulls', 'api --method GET repos/acme/widgets', 'api --method=GET repos/acme/widgets', 'api -i user', 'api -iq .login user',
    'api -XGET user', 'api -iXGET user', 'api -iX GET user', 'api -H "Accept: application/vnd.github+json" repos/acme/widgets', 'api --paginate --slurp repos/acme/widgets/issues', 'api repos/acme/widgets/contents/file -t "{{.content}}"',
    // Help, wherever it is certain to be help.
    'pr -h', 'pr create -h', 'pr create --help', '--help pr create', 'pr --help create', 'pr create --title t --body b -h', 'pr create --title=t --help', 'pr create --draft --help', 'pr create --web -h', 'pr merge --help', 'pr merge 5 -h', 'pr merge 5 --squash -h', 'pr merge 5 --admin --help',
    'pr close -h', 'pr comment 5 --help', 'pr review 5 --approve --help', 'issue create -h', 'issue close 5 --help', 'release create --help', 'release create v1 -h', 'release delete v1 --yes --help', 'repo create -h', 'repo create --help', 'repo delete --help', 'repo clone -h', 'workflow run -h', 'run rerun --help', 'run watch -h',
    'secret set -h', 'variable --help', 'gist create -h', 'extension -h', 'extension install --help', 'alias set --help', 'config set --help', 'auth -h', 'auth login --help', 'auth login -h', 'auth token --help', 'auth token -h', 'auth status --help', 'auth status -h', 'auth refresh --help', 'api -h', 'api --help', 'api -X POST --help',
    // After an option or a name that was not known when this was written, too.
    'pr view 5 --brand-new --help', 'pr create --brand-new --help', 'pr merge 5 -s --help', 'pr merge 5 -sd -h', 'pr create -f --help', 'pr review 5 --comment --help', 'pr view 5 --comments --help', 'extension install acme/gh-ship --force --help', 'copilot --help', 'agent-task --help', 'agent-task create --help', 'agent-task list -h', 'ship --help', 'co --help', 'extension exec ship --help',
    'label create --help', 'codespace -h', 'cache delete --help', 'project item-add -h', 'ssh-key add --help', 'search -h', 'org --help', 'attestation -h', 'completion -h',
  ]
  assert.deepEqual(await stopped(f, words.map(said => `gh ${said}`)), [])
  assert.equal(readFileSync(f.ghRan, 'utf8').trimEnd().split('\n').length, words.length, 'each one reached gh')
  assert.deepEqual(await stopped(f, ['gh pr view 5 && gh pr checks 5', 'gh pr list | head -5', 'gh pr create -h 2>&1 | head -20', 'gh auth login --help 2>&1', 'GH_PAGER=cat gh pr view 5', 'gh run list --limit 3; git status']), [])
})
