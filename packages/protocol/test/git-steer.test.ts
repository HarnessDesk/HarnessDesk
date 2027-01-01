import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gitAliasResolver, gitCommandLine, parseGitWrite, parseGitCommand, redactGitCommand, type GitAnswer } from '../src/git-steer.js'

test('a refused compound keeps what its command was', () => {
  const credential = parseGitCommand('gh auth token | cat')
  assert.ok(credential?.kind === 'unmappable' && credential.credential && !credential.forge, JSON.stringify(credential))
  assert.equal(credential.reason, 'HarnessDesk does not hand out forge credentials; use the pr_* tools for forge work.')
  for (const command of ['gh release create v1; true', 'true && gh pr comment 5 --body hi']) {
    const forge = parseGitCommand(command)
    assert.ok(forge?.kind === 'unmappable' && forge.forge && !forge.credential, `${command}: ${JSON.stringify(forge)}`)
  }
  const push = parseGitCommand('true && git push origin x')
  assert.ok(push?.kind === 'unmappable' && !push.forge && !push.credential, JSON.stringify(push))
})

test('git push argv maps only a single branch push', () => {
  for (const args of [['push'], ['push', '-u', 'origin', 'x'], ['push', 'origin', 'HEAD:x'], ['push', '--force-with-lease', 'origin', 'x'], ['push', 'origin', 'HEAD:refs/heads/x']]) assert.equal(parseGitWrite('git', args)?.kind, 'push')
  for (const args of [['push', '--delete', 'origin', 'x'], ['push', '--tags'], ['push', 'origin', 'x', 'y'], ['push', '--mirror'], ['push', 'origin', ':x'], ['-c', 'alias.x=push', 'push'], ['push', '--receive-pack=evil']]) assert.equal(parseGitWrite('git', args)?.kind, 'unmappable')
  assert.equal(parseGitWrite('git', ['status']), null)
  assert.equal(parseGitWrite('git', ['log', '--grep', 'push']), null)
  assert.equal(parseGitWrite('gh', ['pr', 'view']), null)
})
test('forge argv preserves body text and maps supported options', () => {
  assert.deepEqual(parseGitWrite('gh', ['pr', 'create', '--title=T', '--body', 'two words', '--base', 'development', '--draft']), { kind: 'forge', tool: 'pr_create', args: { title: 'T', body: 'two words', base: 'development', draft: true } })
  assert.equal(parseGitWrite('gh', ['pr', 'create', '--fill'])?.kind, 'forge')
  assert.equal(parseGitWrite('gh', ['pr', 'merge', '42', '--squash', '--match-head-commit', 'a'.repeat(40)])?.kind, 'forge')
  assert.equal(parseGitWrite('gh', ['issue', 'comment', '42', '--body-file', 'body.txt'])?.kind, 'forge')
  assert.equal(parseGitWrite('gh', ['pr', 'edit', '--web'])?.kind, 'unmappable')
})
test('shell inspection catches absolute binaries, quoting and compound writes', () => {
  assert.equal(parseGitCommand('/usr/bin/git push -u origin x')?.kind, 'push')
  assert.equal(parseGitCommand('gh pr create --title "two words" --body \'hello\'')?.kind, 'forge')
  for (const command of ['git status; /usr/bin/git push', 'git push | cat', 'env X=1 git push', 'git push $(branch)']) assert.equal(parseGitCommand(command)?.kind, 'unmappable')
  assert.equal(parseGitCommand('echo "git push"'), null)
  assert.deepEqual(parseGitCommand("gh pr create --title Title --body ''"), { kind: 'forge', tool: 'pr_create', args: { title: 'Title', body: '' } })
})

test('R3 login shells unwrap recursively and read commands never become writes', () => {
  for (const command of ["/bin/zsh -lc 'git push origin x'", 'bash -lc "git push -u origin x"', "bash -c 'git push'", 'cd /repo && git push origin x']) assert.equal(parseGitCommand(command)?.kind, 'push', command)
  for (const command of ['echo git push', 'man git push', '/usr/bin/git push --help', 'git push --dry-run', 'git push -n', 'git -C dir log push']) assert.equal(parseGitCommand(command), null, command)
})
test('R3 aliases, alternate transports and forge mutations fail closed', () => {
  for (const args of [['-c', 'alias.p=push', 'p'], ['subtree', 'push', '--prefix=a', 'origin', 'x'], ['send-pack', 'origin', 'x'], ['http-push'], ['lfs', 'push']]) assert.equal(parseGitWrite('git', args)?.kind, 'unmappable', args.join(' '))
  for (const args of [['api', '-X', 'POST', 'repos/acme/widgets/pulls/1/merge'], ['api', 'repos/acme/widgets', '-f', 'a=b'], ['pr', 'close', '5'], ['pr', 'ready', '5'], ['issue', 'create'], ['pc'], ['alias', 'set', 'pc', 'pr create'], ['release', 'create'], ['repo', 'delete']]) assert.equal(parseGitWrite('gh', args)?.kind, 'unmappable', args.join(' '))
  assert.equal(parseGitWrite('gh', ['api', '-X', 'GET', 'repos/acme/widgets']), null)
})

// Final review: each reproduced spelling must remain visible at every layer.
export const finalWriteArgv: readonly (readonly [string, readonly string[]])[] = [
  ...[['-P'], ['-p'], ['--exec-path=/fixture'], ['--no-replace-objects'], ['-c', 'color.ui=never']].map(prefix => ['git', [...prefix, 'push', 'origin', 'x']] as const),
  ...[['-o', '--dry-run'], ['--push-option', '-n'], ['--repo', '--help'], ['--receive-pack', '-h'], ['--exec', '--help']].map(options => ['git', ['push', ...options, 'origin', 'x']] as const),
  ['gh', ['pr', 'merge', '5', '--subject', '-h', '--squash']],
  ['gh', ['pr', 'comment', '5', '-R', 'other/repo', '--body', '-h']],
  ['gh', ['api', '-X', 'DELETE', 'repos/acme/widgets/git/refs/heads/x', '-p', '-h']],
]
for (const [binary, argv] of finalWriteArgv) test(`final argv remains a write: ${binary} ${argv.join(' ')}`, () => {
  assert.ok(parseGitWrite(binary, argv), 'must not silently pass through')
})
for (const wrapper of ['bash -l -c', '/bin/bash --login -c', 'bash -i -c', 'zsh -l -c', '/bin/zsh -ilc', 'sh -c']) test(`final shell flags: ${wrapper}`, () => {
  assert.equal(parseGitCommand(`${wrapper} 'git push origin x'`)?.kind, 'push')
  assert.equal(parseGitCommand(`${wrapper} "bash -l -c 'git push origin x'"`)?.kind, 'push')
})
for (const argv of [['rm', 'f'], ['mv', 'f', 'g'], ['merge-base', 'HEAD', 'HEAD'], ['show-ref'], ['-c', 'color.ui=never', 'status'], ['-c', 'core.quotepath=false', 'diff'], ['submodule', 'update'], ['sparse-checkout', 'list']]) test(`final non-write passes: git ${argv.join(' ')}`, () => assert.equal(parseGitWrite('git', argv), null))
test('help words only count as flags', () => {
  assert.equal(parseGitWrite('git', ['push', '--dry-run']), null)
  assert.equal(parseGitWrite('gh', ['pr', 'comment', '5', '--help']), null)
  assert.equal(parseGitWrite('gh', ['pr', 'comment', '5', '--body', '-h'])?.kind, 'forge')
})

test('final unknown verbs are native; resolved aliases are classified by their expansion', () => {
  assert.equal(parseGitWrite('git', ['p']), null)
  assert.equal(parseGitWrite('git', ['p'], name => name === 'p' ? 'push origin x' : null)?.kind, 'push')
  assert.equal(parseGitWrite('git', ['s'], name => name === 's' ? 'status --short' : null), null)
  assert.equal(parseGitWrite('git', ['p'], () => '!git push origin x')?.kind, 'unmappable')
  assert.equal(parseGitWrite('git', ['--exec-path', 'push']), null, 'git prints its exec path and exits')
})

test('a credential read is named by its own two words, never by what was typed after them', () => {
  const named = (command: string) => { const write = parseGitCommand(command); return write?.kind === 'unmappable' ? write.credential : undefined }
  assert.equal(named('gh auth token --hostname github.com'), 'gh auth token')
  assert.equal(named('gh auth git-credential get'), 'gh auth git-credential')
  assert.equal(named("bash -c 'gh auth token not-a-token-123'"), 'gh auth token')
})

const readOf = (write: ReturnType<typeof parseGitWrite>) => write?.kind === 'unmappable' ? write.credential : undefined
const ALIASES: Record<string, string> = { cf: 'credential fill', c: 'credential' }
const alias = (verb: string) => ALIASES[verb] ?? null

test('gh auth status with its token flag is a credential read, wherever the flag stands', () => {
  for (const args of ['--show-token', '-t', '--show-token=true', '-t=true', '-at', '-ta', '-th github.com', '-h github.com -t', '-t -h github.com',
    '--hostname github.com --show-token', '-a --show-token', '--show-token=false -t']) {
    const write = parseGitWrite('gh', ['auth', 'status', ...args.split(' ')])
    assert.equal(readOf(write), 'gh auth status --show-token', args)
    assert.equal(write?.kind === 'unmappable' && write.reason, 'HarnessDesk does not hand out forge credentials; use the pr_* tools for forge work.', args)
  }
  for (const args of ['auth --show-token=true status', '--show-token=true auth status'])
    assert.equal(readOf(parseGitWrite('gh', args.split(' '))), 'gh auth status --show-token', args)
})

test('gh auth status without the token flag goes on', () => {
  for (const args of ['', '--hostname github.com', '--hostname=github.com', '-h github.com', '-a', '--active', '--json hosts', '--show-token=false',
    '-t=false', '-t --show-token=false', '-ht', '--hostname -t', '-h -t', '--help', '-t --help', '-- -t'])
    assert.equal(parseGitWrite('gh', ['auth', 'status', ...args.split(' ').filter(Boolean)]), null, args)
})

test('git credential fill is a credential read, behind global options and through an alias', () => {
  for (const args of ['credential fill', '-C /work credential fill', '-C/work credential fill', '-c a.b=c credential fill', '--git-dir=.git credential fill',
    '--no-pager credential fill', 'cf', '-C /work cf', '-c alias.cf=credential cf', 'c fill', '-c a.b=c c fill'])
    assert.equal(readOf(parseGitWrite('git', args.split(' '), alias)), 'git credential fill', args)
})

test('git credential approve and reject, the built-in helpers and ordinary Git work go on', () => {
  for (const args of ['credential approve', 'credential reject', 'c approve', 'credential', 'credential --help', 'credential fill --help',
    'credential-store get', 'credential-cache get', 'credential-osxkeychain get', 'fetch origin', '-C /work fetch', 'pull', 'clone https://example.invalid/a.git',
    'config credential.helper store', 'help credential'])
    assert.equal(parseGitWrite('git', args.split(' '), alias), null, args)
})

test('in a command line, only the words of that command count', () => {
  for (const command of ['gh auth status && ls -lt', 'gh auth status; tail -t x', 'gh auth status | sort -t: -k2', 'gh auth status\nls -lt',
    'gh auth status 2>&1 | grep -t x', 'gh auth status # -t would print it', 'ls # gh auth status -t', 'echo run gh auth status -t',
    'git commit -m "gh auth status -t"', 'grep -r "git credential fill" docs', '(gh auth status) && ls -t'])
    assert.equal(readOf(parseGitCommand(command)), undefined, JSON.stringify(command))
  for (const command of ['gh auth status -t', 'gh auth status -t 2>&1', 'gh auth status 2>&1 -t', 'gh auth status > out.txt -t', 'gh auth status &> out.txt -t',
    "bash -c 'gh auth status -t'", 'X=$(gh auth status -t)', 'ls && gh auth status --show-token'])
    assert.equal(readOf(parseGitCommand(command)), 'gh auth status --show-token', command)
  for (const command of ['git credential fill', 'cd x && git credential fill', "sh -c 'git -c a.b=c credential fill'", 'git credential fill < request.txt'])
    assert.equal(readOf(parseGitCommand(command)), 'git credential fill', command)
})

// A typed line is read for the write in it, whether Git and gh are named plainly or by a path.
test('git named by a path is still read as the push it is', () => {
  for (const command of [
    '/usr/bin/git push origin x', '/opt/homebrew/bin/git push origin x', './bin/git push origin x', '../git push origin x',
    '"/usr/bin/git" push origin x', "'/usr/bin/git' push origin x", '\\git push origin x', 'g""it push origin x',
    '"/Applications/A B/bin/git" push origin x', '"/tmp/it\'s here/git" push origin x', '/tmp/a\\ b/git push origin x', '"/tmp/n\nl/git" push origin x',
    "bash -c '/usr/bin/git push origin x'", "bash -lc '/usr/bin/git push origin x'", "zsh -lc '/usr/bin/git push origin x'",
    'cd "a b" && /usr/bin/git push origin x',
  ]) assert.equal(parseGitCommand(command)?.kind, 'push', JSON.stringify(command))
})
test('git reached through a path, a variable or another program inside a longer line is refused', () => {
  for (const command of [
    '"$(git --exec-path)/git" push origin x', '$(which git) push origin x', '`which git` push origin x', 'env -i /usr/bin/git push origin x',
    'command -p git push origin x', 'nohup /usr/bin/git push origin x', 'sudo git push origin x', 'PATH=/usr/bin:$PATH git push origin x',
    'FOO=1 /usr/bin/git push origin x', 'GIT_DIR=.git git push origin x', 'true; /usr/bin/git push origin x', 'find . -exec /usr/bin/git push origin x \\;',
    '/usr/bin/git -C dir push', '/usr/bin/git -c a=b push', '/usr/bin/git -c alias.q=push q',
  ]) assert.equal(parseGitCommand(command)?.kind, 'unmappable', JSON.stringify(command))
})
test('gh named by a path is still read as the forge write or credential read it is', () => {
  assert.equal(parseGitCommand('/usr/local/bin/gh pr merge 5')?.kind, 'forge')
  assert.equal(parseGitCommand('"/a b/gh" pr merge 5')?.kind, 'forge')
  const read = parseGitCommand('/opt/homebrew/bin/gh auth token')
  assert.ok(read?.kind === 'unmappable' && read.credential === 'gh auth token', JSON.stringify(read))
})

// Words the typed line can be misread by: another command's options, an aim for output.
const PUSH = '/usr/bin/git push origin x'
test('a help word or a dry run counts only in the command it belongs to', () => {
  for (const command of [`${PUSH} | tail -n 3`, `${PUSH} && ls -h`, `${PUSH}\nls -n`, `${PUSH}; head -n 5 file`, 'gh pr merge 5 && df -h', 'gh auth token; ls --help'])
    assert.equal(parseGitCommand(command)?.kind, 'unmappable', JSON.stringify(command))
  for (const command of ['git push --dry-run 2>&1 | tail -3', 'git push -n origin x && ls', 'gh pr create -h 2>&1 | head', 'gh repo create -h 2>&1 | head -20', 'gh auth login -h > help.txt', 'ls # git push -n', 'ls # see gh pr create -h'])
    assert.equal(parseGitCommand(command), null, JSON.stringify(command))
})
test('where the output goes is not a word of the command', () => {
  for (const command of ['/usr/bin/git >/dev/null push origin x', '/usr/bin/git 2>&1 push origin x', '>out.txt /usr/bin/git push origin x', '/usr/bin/gh > out.txt pr merge 5']) assert.ok(parseGitCommand(command), JSON.stringify(command))
})

test('a push said in words that cannot be translated is still known to be one', () => {
  for (const args of [['push', '--tags'], ['-C', 'a', 'push'], ['push', 'origin', 'x', 'y'], ['push', 'other', 'x'], ['send-pack', 'x'], ['subtree', '-P', 'a', 'push', 'o', 'x']]) {
    const write = parseGitWrite('git', args)
    assert.ok(write?.kind === 'unmappable' && write.push, args.join(' '))
  }
  for (const args of [['credential', 'fill'], ['--unknown', 'status']]) { const write = parseGitWrite('git', args); assert.ok(write?.kind === 'unmappable' && !write.push, args.join(' ')) }
})
test('what an alias stands for that could not be read is held, and an alias named by a variable too', () => {
  assert.equal(parseGitWrite('git', ['q'], () => undefined)?.kind, 'unmappable')
  const git = gitAliasResolver(args => args.some(arg => arg.startsWith('--config-env')) ? { code: 128, stdout: '', stderr: '' } : args[0] === '--list-cmds=deprecated' ? { code: 129, stdout: '', stderr: '' } : args[0]!.startsWith('--list-cmds') ? { code: 0, stdout: 'status push config', stderr: '' } : { code: 0, stdout: 'alias.st\nstatus\0', stderr: '' })
  assert.equal(parseGitWrite('git', ['--config-env=alias.q=V', 'q'], git)?.kind, 'unmappable')
  assert.equal(parseGitWrite('git', ['--config-env=alias.q=V', 'status'], git), null)
  assert.equal(parseGitWrite('git', ['--config-env=color.ui=V', 'st'], git), null)
  assert.equal(parseGitWrite('git', ['st'], gitAliasResolver(() => undefined))?.kind, 'unmappable', 'Git did not answer in time')
})

/** A Git that answers from these, and what it was asked. */
const asking = (answers: { readonly list?: GitAnswer; readonly settings?: string }) => {
  const asked: (readonly string[])[] = []
  const said = (stdout: string, stderr = '', code = 0): GitAnswer => ({ code, stdout, stderr })
  const resolve = gitAliasResolver(args => {
    asked.push(args)
    if (args.some(arg => arg.startsWith('--list-cmds=deprecated'))) return said('whatchanged\n')
    // What is a program of its own in Git's folder stands only in the list called main.
    if (args.some(arg => arg.startsWith('--list-cmds'))) return answers.list && { ...answers.list, stdout: answers.list.stdout.replace(args.some(arg => arg.includes('main')) ? '' : 'filter-branch\n', '') }
    if (args.includes('config')) return said((answers.settings ?? 'help.autocorrect\nimmediate').split('|').map(entry => `${entry}\0`).join(''))
    return said('', 'The most similar command is\n\tpush\n', 1)
  })
  return { resolve, bare: () => asked.filter(args => !args.includes('config') && !args.some(arg => arg.startsWith('--list-cmds'))).map(args => args.join(' ')) }
}
test('a name is looked up only where it is certain to be no command', () => {
  const list = { code: 0, stdout: 'stash\nfilter-branch\npush\nwhatchanged\n', stderr: '' }
  for (const [answer, verb] of [[undefined, 'stash'], [{ code: 129, stdout: '', stderr: '' }, 'stash'], [list, 'stash'], [list, 'filter-branch'], [list, 'whatchanged'], [list, 'Stash']] as const) {
    const git = asking({ ...(answer ? { list: answer } : {}) })
    git.resolve(verb, [])
    assert.deepEqual(git.bare(), [], `${verb} ${answer?.code}`)
  }
  const git = asking({ list })
  assert.deepEqual(git.resolve('psuh', []), ['push'])
  assert.equal(git.bare().length, 1)
  assert.ok(git.bare()[0]!.endsWith('psuh -h'))
  // No list in time is no answer, and a Git that has none is read as before.
  assert.equal(parseGitWrite('git', ['stash'], asking({}).resolve)?.kind, 'unmappable')
  assert.equal(parseGitWrite('git', ['stash'], asking({ list: { code: 129, stdout: '', stderr: '' } }).resolve), null)
})
test('an alias with a dot in its name is found with any capitals', () => {
  const git = asking({ list: { code: 0, stdout: 'push', stderr: '' }, settings: 'alias.Go.now\npush origin x' })
  for (const verb of ['Go.now', 'Go.Now', 'go.now']) assert.equal(parseGitWrite('git', [verb], git.resolve)?.kind, 'push', verb)
})
test('a shortened option takes its value with it', () => {
  for (const words of [['--e', '-n'], ['--e', '--help'], ['--ex', '-n'], ['--rep', '-n'], ['--pus', '-n']]) assert.ok(parseGitWrite('git', ['push', ...words, 'origin', 'x']), words.join(' '))
  for (const words of [['--e', 'git-receive-pack', '-n'], ['--rep=origin', '-n'], ['-n', '--e', '--no-dry-run']]) assert.equal(parseGitWrite('git', ['push', ...words, 'origin', 'x']), null, words.join(' '))
})
test('what is repeated of a command holds no secret and is one line', () => {
  for (const command of ['git push ssh://jane:not-real@example.com/a.git x', "git push 'https://jane:not-real/x@example.com/a.git' x", 'git push https://jane:p@not-real@example.com/a.git', 'git -c http.extraHeader="X-Key: not-real" push', "git -c 'http.https://example.com/.extraheader=X-Key: not-real' push",
    "GIT_CONFIG_VALUE_0='X-Key: not-real' git push", "gh api -H 'X-Key: not-real' x", "gh api '-HX-Key: not-real' x", 'gh api --header "Authorization: token not-real" x', 'GH_TOKEN=not-real gh pr close 5', 'curl -H Authorization:\\ Bearer\\ not-real x', 'git push && echo "Authorization: Basic not-real"',
    'gh pr create --body "one\nnot-real"', 'tool --password not-real', "git -c credential.helper='!f() { echo password=not-real; }; f' push", 'gh secret set A --body not-real'])
    assert.doesNotMatch(redactGitCommand(command), /not-real/, redactGitCommand(command))
  for (const command of ['git push origin x', 'git push git@example.com:acme/widgets.git x', 'gh pr create -H topic -B main', 'gh auth status --show-token --hostname example.com', 'git push https://example.com/acme/widgets.git x']) assert.equal(redactGitCommand(command), command)
  assert.equal(gitCommandLine('git push origin x'), 'git push origin x')
  assert.equal(gitCommandLine('git push origin x\nnpm test\n'), 'git push origin x …')
  const long = gitCommandLine(`git push origin ${'x'.repeat(5000)}`)
  assert.ok(long.length < 170 && long.endsWith(' …'), long)
  for (const long of [`cat ${'a/b+c='.repeat(40_000)}`, `cat ${'a://'.repeat(40_000)}`]) { const started = Date.now(); redactGitCommand(long); assert.ok(Date.now() - started < 5000) }
})
