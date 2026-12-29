import assert from 'node:assert/strict'
import test from 'node:test'

import { approvalReach, hostOf, outsideProject, type Approval, type ReachGround } from '../src/index.js'

const ground: ReachGround = {
  cwd: '/Users/jane/code/widgets',
  home: '/Users/jane',
  roots: ['/Users/jane/code/widgets', '/Users/jane/trees/widgets-fix'],
}

const command = (line: string, cwd = ground.cwd!): Approval => ({
  id: 'ask', sessionId: 's', requestedAt: 1, type: 'command', command: line, cwd, actions: [], options: [],
} as unknown as Approval)

const reach = (line: string, over: Partial<ReachGround> = {}, cwd?: string) =>
  approvalReach(command(line, cwd ?? over.cwd ?? ground.cwd!), { ...ground, ...over })

/** Every mark a line gets, paths first. */
const marks = (line: string): readonly string[] => {
  const found = reach(line)
  return [...found.paths, ...found.hosts]
}
const table = (rows: readonly (readonly [string, readonly string[]])[]) => () => {
  const wrong = rows.flatMap(([line, expected]) => {
    const got = marks(line)
    return JSON.stringify(got) === JSON.stringify(expected) ? [] : [`${line} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`]
  })
  assert.equal(wrong.length, 0, `${wrong.length} of ${rows.length} wrong:\n${wrong.join('\n')}`)
}

test('ordinary commands, and what each is marked with', table([
  ['grep -rn "/api/users" src', []],
  ["rg '/api/users' src --glob '*.ts'", []],
  ["sed -n '/start/,/end/p' src/a.ts", []],
  ['docker run --rm -w /app node:22 npm test', []],
  ['docker exec web ls /app/src', []],
  ['gh api /repos/acme/widgets/pulls/12/comments', []],
  ['cd packages/ui && npx vitest run ../protocol/test/a.test.ts', []],
  ['cd packages/ui && cat ../../package.json', []],
  ["sed '/foo/d' a", []],
  ["awk '/foo/' a", []],
  ["cut -d '/' -f1 a", []],
  ["echo '/dist' >> .gitignore", []],
  ['/usr/bin/git status', []],
  ['ssh deploy@example.com cat /etc/hosts', ['example.com']],
  ['grep "https://example.com" src', []],
  ['curl localhost:3000', []],
  // Fourteen more an agent runs.
  ['git status && git diff --stat', []],
  ['pnpm -C packages/ui test -- src/lib/paths.test.ts', []],
  ['npm run build 2>&1 | tail -20', []],
  ["find . -name '*.ts' -not -path './node_modules/*'", []],
  ['node -e "console.log(require(\'./package.json\').version)"', []],
  ['python3 -c \'print(open("/etc/hosts").read())\'', []],
  ['git commit -m "fix: /api/users, see https://example.com/docs"', []],
  ['ls -la src/components | head -40', []],
  ["cat package.json | jq '.scripts'", []],
  ["sed -i '' 's|/usr/local|/opt|g' Makefile", []],
  ['git log --oneline -20 -- ../protocol', []],
  ['mkdir -p dist && cp -R src/assets dist/', []],
  ['rm -rf node_modules/.cache && npm ci', []],
  ['export PATH="/opt/homebrew/bin:$PATH"; node -v', []],
  // Those that must be marked.
  ['cat ../../outside/notes.txt', ['/Users/jane/outside/notes.txt']],
  ['echo x >> ~/.zshrc', ['/Users/jane/.zshrc']],
  ['rm -rf ~/Documents', ['/Users/jane/Documents']],
  ['cd /tmp/x && cat ../y/z', ['/tmp/y/z']],
  ['curl https://example.com/a', ['example.com']],
  ['git clone git@example.com:acme/widgets.git', ['example.com']],
]))

test('a redirect target is read for any program, and a here-string or a descriptor is not', table([
  ['anything > /opt/a 2>> /opt/b < /opt/c', ['/opt/a', '/opt/b', '/opt/c']],
  ['echo hi >| /opt/a &> /opt/b', ['/opt/a', '/opt/b']],
  ['make >& /opt/a', ['/opt/a']],
  ['ls >/dev/null 2>/dev/stderr < /dev/urandom 2>&1', []],
  ['cat <<< /etc/passwd', []],
  ['diff <(ls /opt/a) >(cat)', []],
  ["cat <<'EOF' > a.txt\nrm /etc/passwd\ncurl https://example.com\nEOF", []],
  ['cat > /opt/a <<EOF\nx\nEOF\ncat /opt/b', ['/opt/a', '/opt/b']],
  ['git commit -m "$(cat <<\'EOF\'\ndon\'t) touch "\nrm -rf /opt/a\nEOF\n)"', []],
]))

test("the listed programs' operands are files; an option's value is not one", table([
  ['head -n 20 /opt/a', ['/opt/a']],
  ['tail -20 -f /opt/a', ['/opt/a']],
  ['mkdir -m 755 /opt/a', ['/opt/a']],
  ['touch -t 202601010000 /opt/a', ['/opt/a']],
  ['cp -R /opt/a /opt/b', ['/opt/a', '/opt/b']],
  ['mv a /opt/b', ['/opt/b']],
  ['chmod -R 755 /opt/a', ['/opt/a']],
  ['chmod +x /opt/a', ['/opt/a']],
  ['chown -R jane:staff /opt/a', ['/opt/a']],
  ['du -sh -d 1 /opt/a', ['/opt/a']],
  ['open -a TextEdit /opt/a', ['/opt/a']],
  ['open https://example.com', []],
  ['echo x | tee -a /opt/a', ['/opt/a']],
  ['rm -- -x /opt/a', ['/opt/a']],
  ['ls --color=auto /opt/a', ['/opt/a']],
  ['ln -s ../shared/config /Users/jane/code/widgets/config', []],
  ['ln -s /opt/a config', ['/opt/a']],
  ['rm /opt/a/*.log', ['/opt/a']],
  ['rm *', []],
  ['/bin/cat /opt/a', ['/opt/a']],
  // An option whose shape is not known leaves the whole command unread.
  ['cp -t /opt/a b', []],
  ['ls -I /opt/a /opt/b', []],
  ['stat -f %z /opt/a', []],
  ['chmod -x /opt/a', []],
  ['chmod --reference=/opt/a /opt/b', []],
  ['rm --force /opt/a', []],
  // Another program that only shares a name, or is one the list does not have.
  ['./cat /opt/a', []],
  ['$TOOL /opt/a', []],
  ['find /opt/a -delete', []],
  ['xargs rm /opt/a', []],
  // A word the shell has still to work out.
  ['cat $HOME/x "$(pwd)/../y" `pwd`/../z ${D}/e', []],
  ["cat '~/notes.txt'", []],
]))

test('a quoted path with spaces is one path', table([
  ['cat "/Users/jane/My Notes/a b.txt"', ['/Users/jane/My Notes/a b.txt']],
  ['cat /Users/jane/My\\ Notes/a', ['/Users/jane/My Notes/a']],
  ["cat '/Users/jane/code/widgets/a b.txt'", []],
]))

test('a checkout of the project is inside it, a neighbour with its name as a prefix is not', table([
  ['cat /Users/jane/trees/widgets-fix/a ../../trees/widgets-fix/b ~/code/widgets/c', []],
  ['cat /Users/jane/code/widgets-two/a', ['/Users/jane/code/widgets-two/a']],
]))

test('a plain cd and only a plain cd moves where a relative path starts', table([
  ['cd /opt/a; cat b', ['/opt/a/b']],
  ['cd .. && cat b', ['/Users/jane/code/b']],
  ['cd && cat b', ['/Users/jane/b']],
  ['cd /opt/a && ls', []],
  ['cd /opt/a && rm *', ['/opt/a']],
  ['cd packages\ncat ../b', []],
  // Not read for certain: relative paths go unmarked, absolute ones still count.
  ['cd $DIR && cat ../../../b /opt/c', ['/opt/c']],
  ['cd "$(git rev-parse --show-toplevel)" && cat ../../../b', []],
  ['cd - && cat ../../../b', []],
  ['cd -P /opt/a && cat ../../../b', []],
  ['pushd /opt/a && cat ../../../b', []],
  ['cd /opt/a || cat ../../../b', []],
  ['cd /opt/a && true || cat ../../../b', []],
  ['test -d x && cd /opt/a; cat ../../../b', []],
  ['if true; then\ncd /opt/a\nfi\ncat ../../../b', []],
  ['(cd /opt/a && cat b); cat ../../../c', []],
  ['cd /opt/a | cat ../../../b', []],
  ['cd $DIR; cd /opt/a; cat b', ['/opt/a/b']],
  // `git -C` moves that git command alone; a redirect still starts where the shell is.
  ['git -C /opt/a log > out.txt', []],
]))

test('an operator carries over a new line, and a cd that may not have moved the shell is not believed', table([
  ['cd /opt/a ||\ncat ../../../b', []],
  ['true &&\ncd /opt/a; cat ../../../b', []],
  ['cd /opt/a &&\ncat b', ['/opt/a/b']],
  ['cd /opt/a && (cat b)', ['/opt/a/b']],
  ['(\ncd /opt/a\n)\ncat ../../../b', []],
  ['if true; then cd /opt/a; fi; cat ../../../b', []],
  ['builtin cd /opt/a; cat ../../../b', []],
  ['source ./env.sh && cat ../../../b', []],
]))

test('a chain put in the background moves only its own shell', table([
  ['cd /tmp/site && python3 -m http.server & sleep 2; cat package.json', []],
  ['cd /opt/a && true & cat ../../../b', ['/Users/b']],
  ['cd /opt/a && true &\ncat ../../../b', ['/Users/b']],
  ['cd /opt/a & cat ../../../b', ['/Users/b']],
  ['cd /opt/a && cat b & cat c', ['/opt/a/b']],
  ['cd /opt/a; true & cat b', ['/opt/a/b']],
]))

test('only <<- lets the end word of a here-document be indented', table([
  ['cat <<EOF\n\tEOF\nrm /opt/a\nEOF', []],
  ['cat <<-EOF\n\tbody\n\tEOF\nrm /opt/a', ['/opt/a']],
]))

test('a name under .localhost is this machine, and a refspec is no host', table([
  ['curl http://app.localhost:3000 https://a.b.localhost/', []],
  ['git push origin release@1.2:release', []],
  ['git fetch origin release@v1.2:release', []],
  ['git push deploy@example.com:/srv/app.git main', ['example.com']],
]))

test('after a cd inside braces, relative paths get no mark', table([
  ['[ -d packages/ui ] && { cd packages/ui; cat ../README.md; }', []],
  ['{ cd /opt/a; }; cat ../../../b /opt/c', ['/opt/c']],
  ['{\ncd /opt/a\ncat ../../../b\n}', []],
  ['! cd /opt/a; cat ../../../b', []],
]))

test('without a scheme, a name with no dot is a host only for rsync and scp with a user', table([
  ['git push origin deploy@prod:main', []],
  ['git clone git@example.com:acme/widgets.git', ['example.com']],
  ['rsync --chown www:www a b', []],
  ['scp 12:30.log b', []],
  ['rsync -a ./ deploy@prod:/srv/', ['prod']],
  ['scp a build.example.com:/srv/', ['build.example.com']],
]))

test('a word that only steers a program is no file, and no empty host is named', table([
  ['less +G a.log', []],
  ['cd /opt && less +F a.log', ['/opt/a.log']],
  ['curl ./x ../y', []],
]))

test('sudo, env, an assignment and a shell wrapper are looked through', table([
  ['sudo cat /opt/a', ['/opt/a']],
  ['sudo -u deploy rm /opt/a', ['/opt/a']],
  ['env -i A=1 cat /opt/a', ['/opt/a']],
  ['LANG=C cat /opt/a', ['/opt/a']],
  ['sudo -i cat ../../../a', []],
  ["/bin/zsh -lc 'cat ../../outside/a'", ['/Users/jane/outside/a']],
  ['bash -c "sh -c \'cat /opt/a\'"', ['/opt/a']],
  ["cd /opt && bash -lc 'cat a'", ['/opt/a']],
  ['bash -c "cat $(pwd)/../../../a"', []],
  ['bash /opt/a.sh', []],
]))

test('the folder a command runs in is said on its own, and the line still names what it names', () => {
  const out = reach('rm -rf /Users/jane/elsewhere', {}, '/Users/jane/elsewhere')
  assert.equal(out.runsOutside, '/Users/jane/elsewhere')
  assert.deepEqual(out.paths, ['/Users/jane/elsewhere'])
  assert.equal(reach('ls').runsOutside, null)
  // A request that does not say where it runs gets no relative path, only absolute ones.
  const unplaced = { id: 'a', sessionId: 's', requestedAt: 1, type: 'permission', asks: 'command', summary: 's', command: 'cat ../../x /opt/y', options: [] }
  assert.deepEqual(approvalReach(unplaced as unknown as Approval, ground).paths, ['/opt/y'])
})

test('with the project not known, no path is marked and an address still is', () => {
  assert.deepEqual(reach('cat /etc/hosts && curl https://example.com', { roots: [] }, '/tmp/x'), { paths: [], hosts: ['example.com'], runsOutside: null })
})

test('addresses are read from the programs that certainly reach them', table([
  ['curl -sSL -H "Accept: text/plain" -o out.txt https://example.com/a?b=1', ['example.com']],
  ['curl -d https://not.example.net https://example.com', ['example.com']],
  ['curl example.com/install', ['example.com']],
  ['wget -q -O - ftp://files.example.com/a', ['files.example.com']],
  ['curl --url https://example.com', ['example.com']],
  ['curl --unknown-option https://example.com', []],
  ['curl "https://example.com/$PAGE"', ['example.com']],
  ['curl https://$HOST/x https://example.com$X', []],
  ['git fetch git://example.net/x', ['example.net']],
  ['git -c a=b push ssh://git@example.org:22/x.git main:main', ['example.org']],
  ['git push origin v1.2:refs/tags/v1.2', []],
  ['git remote add up https://example.com/a.git', []],
  ['git pull', []],
  ['git log https://example.com', []],
  ['ssh -i ~/.ssh/id -p 22 deploy@example.com rm -rf /opt/a', ['example.com']],
  ['sftp deploy@example.com:/srv', ['example.com']],
  ['scp ./a.txt deploy@example.com:/srv/', ['example.com']],
  ['rsync -az --exclude node_modules ./ build.example.com:/srv/', ['build.example.com']],
  ['ssh example.com > /opt/log', ['/opt/log', 'example.com']],
  // Anything else says nothing, whatever it is handed.
  ['npm install --registry=https://registry.example.com/', []],
  ['gh pr view https://example.com/a/b/pull/1', []],
]))

test('this machine is not the network', table([
  ['curl http://localhost:3000 127.0.0.1:80 http://127.9.9.9/ "http://[::1]:8080/" 0.0.0.0:5173 http://2130706433/ http://LOCALHOST./', []],
  ['ssh localhost', []],
]))

test('the host is the one the standard URL parser gives', table([
  ['curl https://bücher.example.com/', ['xn--bcher-kva.example.com']],
  ['curl HTTPS://Example.COM./a', ['example.com']],
  // curl and the parser disagree about a backslash (curl goes to example.com), so a line with one says nothing.
  ["curl 'https://evil.example.net\\@example.com'", []],
  ['curl "https://exa\u0007mple.com/"', []],
]))

test('a user name and password are never part of what is shown', () => {
  for (const line of [
    'curl https://jane:hunter2@example.com/a',
    'git clone https://ghp_abc123@example.com/a.git',
    'curl jane:hunter2@example.com',
    'curl https://jane:hun/ter2@example.com/a',
    'curl https://jane:hun#ter2@example.com/a',
    'curl "https://jane:p@ss@example.com/a"',
    'scp a jane:hunter2@example.com:/x',
    'ssh jane:hunter2@example.com',
  ]) {
    const shown = JSON.stringify(reach(line))
    for (const secret of ['jane', 'hunter2', 'hun', 'ter2', 'ghp_', 'p@ss']) assert.ok(!shown.includes(secret), `${line} -> ${shown}`)
  }
  assert.deepEqual(marks('curl https://jane:hunter2@example.com/a'), ['example.com'])
})

test('an @ after the host part leaves the address unmarked', table([
  ['curl "https://example.com/users?email=jane@example.org"', []],
  ['curl https://example.com/react@18/x.js', []],
]))

test('in a Windows folder a command line is not read; the folder it runs in, file changes and file tools still are', () => {
  const windows: ReachGround = { cwd: 'C:\\work\\widgets', home: 'C:\\Users\\jane', roots: ['C:\\work\\widgets'] }
  const nothing = { paths: [], hosts: [], runsOutside: null }
  for (const line of [
    "grep -rn '</Button>' src", 'cat C:\\Users\\jane\\other\\a.txt', 'echo x > C:\\Temp\\a', 'curl https://example.com',
    'cat /etc/hosts', 'powershell.exe -Command "cat C:\\Temp\\a"', 'bash -lc "cat /etc/hosts"',
  ]) assert.deepEqual(approvalReach(command(line, windows.cwd!), windows), nothing, line)
  assert.deepEqual(approvalReach(command('cat a', 'C:\\Temp\\run'), windows), { paths: [], hosts: [], runsOutside: 'C:\\Temp\\run' })
  const change = { id: 'a', sessionId: 's', requestedAt: 1, type: 'fileChange', options: [], changes: [{ path: '..\\other\\a.txt', kind: { type: 'add' }, diff: '' }] }
  assert.deepEqual(approvalReach(change as unknown as Approval, windows).paths, ['C:\\work\\other\\a.txt'])
  const read = { id: 'a', sessionId: 's', requestedAt: 1, type: 'permission', summary: 'Read a', options: [] }
  const item = { id: 'i', type: 'toolCall', tool: 'Read a', source: { kind: 'builtin' }, args: { file_path: 'c:\\users\\jane\\b' }, status: 'inProgress' }
  assert.deepEqual(approvalReach(read as unknown as Approval, windows, item as never).paths, ['c:\\users\\jane\\b'])
})

test('a line over 16,384 characters is not read, and the folder it runs in still is', () => {
  const long = `cat /opt/a ${'b '.repeat(8200)}`
  assert.ok(long.length > 16_384)
  assert.deepEqual(reach(long, {}, '/opt/run'), { paths: [], hosts: [], runsOutside: '/opt/run' })
  assert.deepEqual(marks(`cat /opt/a ${'b '.repeat(8000)}`), ['/opt/a'])
})

test('reading takes time in step with the length', () => {
  const hostile = [
    '<<a '.repeat(4000), '<<a\n'.repeat(4000), `cat${' <<a'.repeat(4000)}\n${'x\n'.repeat(4)}`,
    '$('.repeat(8000), '`'.repeat(16000), '"'.repeat(16000), '\\'.repeat(16000), '('.repeat(16000), "bash -c '".repeat(1700),
    `cat ${'/x'.repeat(8000)}`,
  ]
  const started = performance.now()
  for (const line of hostile) for (let round = 0; round < 5; round++) marks(line.slice(0, 16_384))
  assert.ok(performance.now() - started < 2000)
})

test('control and direction characters stay in the name for the card to escape', table([
  ['cat "/tmp/a\u202eb\u0007/c"', ['/tmp/a\u202eb\u0007/c']],
]))

test('a file change names its files, its move and the root it asks for', () => {
  const out = approvalReach({
    id: 'ask', sessionId: 's', requestedAt: 1, type: 'fileChange', options: [], grantRoot: '/opt/shared',
    changes: [
      { path: '../../outside/a.txt', kind: { type: 'update', movePath: '/Users/jane/moved/a.txt' }, diff: '' },
      { path: 'src/b.ts', kind: { type: 'add' }, diff: '' },
    ],
  } as unknown as Approval, ground)
  assert.deepEqual(out.paths, ['/Users/jane/outside/a.txt', '/Users/jane/moved/a.txt', '/opt/shared'])
})

test("a file tool's path and a fetch tool's address come from the row the request belongs to", () => {
  const permission = { id: 'ask', sessionId: 's', requestedAt: 1, type: 'permission', summary: 'Read notes', options: [] } as unknown as Approval
  const from = (tool: string, args: unknown, kind = 'builtin') =>
    approvalReach(permission, ground, { id: 'i', type: 'toolCall', tool, args, source: { kind }, status: 'inProgress' } as never)
  assert.deepEqual(from('Read ../../outside/notes.txt', { file_path: '../../outside/notes.txt' }).paths, ['/Users/jane/outside/notes.txt'])
  assert.deepEqual(from('Grep', { pattern: 'secret', path: '/opt/a' }).paths, ['/opt/a'])
  // One agent titles its content search as the command line; bare, the word is a server's tool name.
  assert.deepEqual(from('grep -n "secret" /opt/a', { pattern: 'secret', path: '/opt/a' }).paths, ['/opt/a'])
  assert.deepEqual(from('grep', { path: '/opt/a' }).paths, [])
  assert.deepEqual(from('Read __init__.py', { path: '/opt/__init__.py' }).paths, ['/opt/__init__.py'])
  assert.deepEqual(from('Fetch', { url: 'https://jane:pw@example.com/a' }).hosts, ['example.com'])
  // A fetch tool reads its address as the URL parser does.
  assert.deepEqual(from('Fetch', { url: 'https://evil.example.net\\@example.com' }).hosts, ['evil.example.net'])
  // Not a file tool: a `path` is only an argument.
  for (const [tool, args] of [
    ['call_api', { path: '/users/1' }], ['open_page', { path: '/users/1' }], ['post_message', { path: '/api/x', content: 'hi' }],
    ['graph', { path: '/users', query: 'x' }], ['read_page', { path: '/users/1' }],
  ] as const) assert.deepEqual(from(tool, args).paths, [], tool)
  assert.deepEqual(from('Read x', { path: '/users/1' }, 'mcp').paths, [])
})

test('nothing is read from a tool that comes from a tool server', () => {
  const read = (approval: Record<string, unknown>, item?: Record<string, unknown>) => approvalReach(
    { id: 'a', sessionId: 's', requestedAt: 1, type: 'permission', options: [], cwd: ground.cwd, ...approval } as unknown as Approval, ground,
    item ? { id: 'i', type: 'toolCall', source: { kind: 'builtin' }, status: 'inProgress', ...item } as never : null)
  const nothing = { paths: [], hosts: [], runsOutside: null }
  // A docker tool's command is the container's, whichever way the card carries it.
  const docker = { tool: 'mcp__docker__run', args: { command: 'cat /etc/hosts', file_path: '/etc/hosts' } }
  assert.deepEqual(read({ summary: 'mcp__docker__run', facts: [{ label: 'Command', value: 'cat /etc/hosts' }] }, docker), nothing)
  assert.deepEqual(read({ summary: 'docker__run', asks: 'command', command: 'cat /etc/hosts', cwd: '/opt' }), nothing)
  assert.deepEqual(read({ summary: 'run (docker MCP Server)', facts: [{ label: 'File', value: '/etc/hosts' }, { label: 'Address', value: 'https://example.com' }] }), nothing)
  assert.deepEqual(read({ summary: 'Allow the docker server to run a tool?', asks: 'tool' }, { tool: 'run', source: { kind: 'mcp', server: 'docker' }, args: docker.args }), nothing)
  // A tool that merely gets a link, or a path, is no fetch tool and no file tool.
  for (const tool of ['create_issue', 'read_file', 'fetch_doc', 'Read (fs MCP Server)']) {
    assert.deepEqual(read({ summary: 'Allow?' }, { tool, args: { url: 'https://github.com/acme/widgets', path: '/etc/hosts', file_path: '/etc/hosts' } }), nothing, tool)
  }
  // The agent's own skill line is still read.
  assert.deepEqual(read({ summary: 'Run a command for the skill', facts: [{ label: 'Skill', value: 'x' }, { label: 'Command', value: 'cat /opt/a' }] }).paths, ['/opt/a'])
})

test('an address counts only with a network scheme', () => {
  const from = (url: string) => approvalReach(
    { id: 'a', sessionId: 's', requestedAt: 1, type: 'permission', summary: 'Fetch', options: [] } as unknown as Approval, ground,
    { id: 'i', type: 'toolCall', tool: 'Fetch', source: { kind: 'builtin' }, args: { url }, status: 'inProgress' } as never).hosts
  for (const url of ['file:///Users/jane/notes.txt', 'docs://index', 'rsync://example.com/a', 'data://x']) assert.deepEqual(from(url), [], url)
  for (const url of ['http', 'https', 'ftp', 'ftps', 'sftp', 'ssh', 'git'].map(scheme => `${scheme}://example.com/a`)) assert.deepEqual(from(url), ['example.com'], url)
  assert.equal(hostOf('file:///Users/jane'), null)
  assert.equal(hostOf('docs://index'), null)
})

test("the desk's own questions are left alone", () => {
  const base = { id: 'ask', sessionId: 's', requestedAt: 1, type: 'permission', summary: 's', options: [] }
  for (const own of [{ gateway: true }, { asks: 'action' }, { browser: { kind: 'browser' } }, { networkAccess: { host: 'example.com' } }]) {
    const approval = { ...base, ...own, facts: [{ label: 'File', value: '/etc/x' }] } as unknown as Approval
    assert.deepEqual(approvalReach(approval, ground), { paths: [], hosts: [], runsOutside: null })
  }
})

test('outsideProject answers for one named path', () => {
  assert.equal(outsideProject('/etc', ground), true)
  assert.equal(outsideProject('src', ground), false)
  assert.equal(outsideProject('read and write everything', ground), false)
})
