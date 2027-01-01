/**
 * An ordinary day of Git: what a developer types runs at once, with no question and no desk
 * needed. Each line is run through the installed stand-ins with no desk to ask, so one that was
 * held would fail and say so, and each is read as a typed line too, as the pre-tool hook reads it.
 *
 * Whatever is held in more of its spellings must leave every line here as it is.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { git, rig, stopped, UNREACHABLE } from './git-stand-in-rig.js'

test('a day of Git goes on with nobody asked', async t => {
  const f = await rig(t)
  mkdirSync(join(f.cwd, 'src')); writeFileSync(join(f.cwd, 'src', 'push.ts'), 'export {}\n'); writeFileSync(join(f.cwd, 'message.txt'), 'git push origin x\n')
  for (const [name, value] of [['st', 'status --short'], ['lg', 'log --oneline --graph'], ['last', 'lg -1'], ['undo', 'reset --soft HEAD~1'], ['amend', 'commit --amend --no-edit'],
    ['try', 'push --dry-run'], ['quoted', 'log --grep "git push"'], ['co', 'switch']] as const) git(f.cwd, 'config', `alias.${name}`, value)
  git(f.cwd, 'config', 'alias.brief.command', 'status --short')
  await f.run('git', { env: f.away })
  assert.deepEqual(await stopped(f, [
    'git --version', 'git -v', 'git --help', 'git -h', 'git help push', 'git --exec-path', 'git push --help >/dev/null', 'git push --dry-run || true', 'git push -n origin x', 'git push --dry-run -u origin x',
    'git push --no-dry-run --dry-run origin x', 'git push -f --dry-run origin HEAD:x', 'git try origin x',
    'git status', 'git status --short --branch', 'git -C . status', 'git -C "$PWD" -c color.ui=never status', 'git --no-pager log -5', 'git --no-pager diff --stat', 'git -P log --oneline -1',
    'git log --oneline -5', 'git log --grep push', 'git log -n 1', 'git log --author=jane -S push', 'git diff', 'git diff HEAD -- src/push.ts', 'git show --stat HEAD', 'git blame file', 'git grep -n widgets',
    'git add -A', 'git add src/push.ts', 'git commit -q -m "git push origin x"', 'git commit -q --allow-empty -m "Hold a git push --force; it’s asked about"', 'git commit -q --allow-empty -m "-n"',
    'git commit -q --allow-empty -m "gh pr create -h" -m "gh auth token"', 'git commit -q --allow-empty -m \'push "x" $(y) `z`\'', 'git commit -q --allow-empty -F message.txt', 'echo "git push" | git commit -q --allow-empty -F -',
    'git -c user.name="Jane Doe" commit -q --allow-empty -m push', 'git commit -q --amend --no-edit --allow-empty', 'git amend -q --allow-empty', 'git undo -q', 'git commit -q --allow-empty -m push -m "--no-dry-run"',
    'git switch -q -c push', 'git switch -q x', 'git co -q push', 'git checkout -q x', 'git branch', 'git branch -a --contains HEAD', 'git branch -d push', 'git branch --show-current',
    'git tag push', 'git tag -l', 'git tag -d push', 'git stash list', 'git stash push -u -m push', 'git stash list', 'git rebase -q HEAD', 'git rebase --quiet --onto HEAD HEAD', 'git merge -q HEAD', 'git merge-base HEAD HEAD',
    'git worktree add -q ../tree -b tree', 'git worktree list', 'git -C ../tree status', 'git -C ../tree st', 'git worktree remove ../tree', 'git cherry-pick --quit', 'git revert --no-edit HEAD || git revert --quit', 'git reset -q --hard HEAD',
    'git fetch', 'git fetch --all --prune', 'git fetch -q origin', 'git fetch --dry-run', 'git remote -v', 'git remote get-url origin', 'git ls-remote origin', 'git config user.name', 'git config --get-regexp "^alias"', 'git config alias.pushes status',
    'git rev-parse HEAD', 'git symbolic-ref HEAD', 'git describe --always', 'git shortlog -sn HEAD', 'git reflog', 'git clean -n', 'git rm -q --cached file', 'git add file', 'git mv file moved', 'git mv moved file', 'git restore --staged .',
    'git submodule status', 'git bisect log || true', 'git notes list', 'git gc -q', 'git maintenance run --task=gc', 'git archive HEAD >/dev/null', 'git bundle create ../b HEAD', 'git format-patch -1 --stdout', 'git apply --check /dev/null || true', 'git sparse-checkout list || true',
    'git st', 'git lg -2', 'git last', 'git brief', 'git quoted', 'git -c alias.q="status --short" q', 'git -C . -c color.ui=never last', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.q GIT_CONFIG_VALUE_0=status git q', 'GIT_PAGER=cat git log -1',
    'C=never git --config-env=color.ui=C st',
    'git subtree -h >/dev/null || true', 'git subtree --prefix=push split >/dev/null || true', 'git subtree -P src split -b push >/dev/null || true',
    'git credential approve </dev/null || true', 'git status && git diff --stat && git log -1', 'git status; git branch | head -5', 'git log -1 2>&1 | head -n 3', 'cd src && git status', 'if git diff --quiet; then echo same; else echo changed; fi',
    'for one in a b; do git status --short; done', 'git log --format="%h %s" $(git merge-base HEAD HEAD)..HEAD', 'echo git push origin x', 'printf "%s\\n" "git push"', 'grep -rn "git push" src || true',
  ]), [])
  // The variable is this line's own, so only the stand-in, which has it, can tell what the name stands for.
  assert.equal((await f.run('S="status --short" git --config-env=alias.q=S q', { env: f.away })).code, 0)
})

test('a mistyped name goes to Git, which says what it knows, whether it corrects names or not', async t => {
  const f = await rig(t)
  assert.deepEqual(await stopped(f, ['git psuh origin x', 'git nothing-near-this', ...['0', 'never', 'show', 'false'].map(value => `git -c help.autocorrect=${value} psuh origin x`)], 1), [])
  git(f.cwd, 'config', 'help.autocorrect', 'immediate')
  assert.deepEqual(await stopped(f, ['git statsu --short', 'git -C . lgo --oneline', 'git comit -q --allow-empty -m "git push origin x"', 'git brnach']), [])
  assert.deepEqual(await stopped(f, ['git nothing-near-this'], 1), [])
})

test('a program that starts Git or gh with an environment of its own finds the real one, and a push of its is held as any other', async t => {
  const f = await rig(t), bare = (rest: string) => `env -i PATH="$HD_STAND:/usr/bin:/bin" HOME="$HOME" ${rest}`
  // `status` takes the quick way, `add` and a commit the other one.
  for (const line of ['git status --short', 'git add -A', 'git -c user.name=Jane -c user.email=dev@example.com commit -q --allow-empty -m "git push"', 'git -C . rev-parse HEAD']) {
    const result = await f.run(bare(line))
    assert.equal(result.code, 0, `${line}: ${result.out}`)
  }
  await f.held(bare('git push origin x'), {}, UNREACHABLE)
  await f.held(bare('gh pr close 5'), {}, UNREACHABLE)
})

test('what Git starts is told nothing of the desk, whichever way the command took', async t => {
  const f = await rig(t)
  git(f.cwd, 'config', 'alias.st', 'status --short'); git(f.cwd, 'config', 'core.fsmonitor', '"$PWD/told.sh"')
  writeFileSync(join(f.cwd, 'told.sh'), '#!/bin/sh\nenv | grep -E "^HD_(TOOLS_|GIT_CALLER)" >> .git/told\nexit 1\n', { mode: 0o700 })
  for (const line of ['git status', 'git st']) await f.run(line, { env: { HD_TOOLS_AGENT: 'fixture', HD_TOOLS_CALLER: 'fixture' } })
  assert.equal(existsSync(join(f.cwd, '.git', 'told')) ? readFileSync(join(f.cwd, '.git', 'told'), 'utf8') : 'the monitor did not run', '')
})
