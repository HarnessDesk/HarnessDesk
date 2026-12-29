import assert from 'node:assert/strict'
import test from 'node:test'

import { approvalReach, outsideProject, type Approval, type ReachGround } from '../src/index.js'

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

const folders = (line: string): readonly string[] => reach(line).folders
const hosts = (line: string): readonly string[] => reach(line).hosts

test('a path climbing out with .. names the folder it lands in', () => {
  assert.deepEqual(folders('cat ../../outside/notes.txt'), ['/Users/jane/outside'])
  assert.deepEqual(folders('ls ..'), ['/Users/jane/code'])
})

test('absolute and home paths outside name their folder', () => {
  assert.deepEqual(folders('cat /Users/jane/other/notes.txt'), ['/Users/jane/other'])
  assert.deepEqual(folders('cat ~/notes.txt'), ['/Users/jane'])
  assert.deepEqual(folders('ls /etc'), ['/etc'])
})

test('a path inside, or inside another checkout of the project, is not marked', () => {
  assert.deepEqual(folders('cat /Users/jane/code/widgets/a.txt ./b.txt src/c.txt'), [])
  assert.deepEqual(folders('cat ~/code/widgets/a.txt src/../a.txt'), [])
  assert.deepEqual(folders('cat /Users/jane/trees/widgets-fix/a.txt ../../trees/widgets-fix/b'), [])
  assert.deepEqual(folders('ls /Users/jane/code/widgets'), [])
  assert.equal(folders('cat /Users/jane/code/widgets-two/a').length, 1)
})

test('a quoted path with spaces is one path', () => {
  assert.deepEqual(folders('cat "/Users/jane/My Notes/a b.txt"'), ['/Users/jane/My Notes'])
  assert.deepEqual(folders("cat '/Users/jane/code/widgets/a b.txt'"), [])
  assert.deepEqual(folders('cat /Users/jane/My\\ Notes/a'), ['/Users/jane/My Notes'])
})

test('a redirect target counts', () => {
  assert.deepEqual(folders('echo hi >> ~/other/log.txt'), ['/Users/jane/other'])
  assert.deepEqual(folders('echo hi>/var/log/x.log 2>&1'), ['/var/log'])
})

test('/dev/null and the like are not marked', () => {
  assert.deepEqual(folders('ls >/dev/null 2>/dev/stderr < /dev/urandom'), [])
})

test("a shell wrapper's inner line counts, and the shell's own path does not", () => {
  assert.deepEqual(folders("/bin/zsh -lc 'cat ../../outside/notes.txt'"), ['/Users/jane/outside'])
  assert.deepEqual(folders('bash -c "sh -c \'cat /opt/x/y\'"'), ['/opt/x'])
  assert.deepEqual(folders("env A=1 bash -lc 'ls'"), [])
  assert.deepEqual(folders("/usr/bin/env A=/opt/x/y bash -lc 'ls' > /var/log/a"), ['/opt/x', '/var/log'])
})

test('words that are not certain paths are left alone', () => {
  assert.deepEqual(folders('cat $HOME/x "$(pwd)/../y" `pwd`/../z ${D}/e'), [])
  assert.deepEqual(folders('git log main..origin/main HEAD~2..HEAD'), [])
  assert.deepEqual(folders('echo "see /etc/hosts for more"'), [])
  assert.deepEqual(folders('ls # /etc/passwd'), [])
  assert.deepEqual(folders("cat <<'EOF' > a.txt\n/etc/passwd\nEOF"), [])
  assert.deepEqual(folders('cat <<< /etc/passwd'), [])
})

test('a program in quotes, a sentence and a remote name are not paths or addresses', () => {
  assert.deepEqual(folders("awk '/total/ {print $2}' a.txt && sed '/^$/d' a.txt && node -e '/* x */ run()'"), [])
  assert.deepEqual(hosts('git commit -m "https://example.com/a is down"'), [])
  assert.deepEqual(folders('scp a deploy@example.com:b/../../c'), [])
  const shown = JSON.stringify(reach('psql postgres://jane:hunter2@example.com/db/../../../x'))
  assert.ok(!shown.includes('hunter2') && !shown.includes('jane:'), shown)
})

test('a glob names only the folder written before it', () => {
  assert.deepEqual(folders('rm /Users/jane/other/*.log'), ['/Users/jane/other'])
  assert.deepEqual(folders('ls /Users/jane/code/widgets/*'), [])
})

test('a substitution is read as its own command', () => {
  assert.deepEqual(folders('echo "x" $(cat /opt/x/y)'), ['/opt/x'])
})

test('the folder a command runs in is said on its own', () => {
  const out = reach('ls', {}, '/Users/jane/elsewhere')
  assert.equal(out.runsOutside, '/Users/jane/elsewhere')
  assert.deepEqual(out.folders, [])
  assert.equal(reach('ls').runsOutside, null)
})

test('with no project folder known, nothing is called outside', () => {
  assert.deepEqual(reach('cat /etc/hosts', { cwd: null, roots: [] }, '/tmp/x'), { folders: [], hosts: [], runsOutside: null })
})

test('an address names its host', () => {
  assert.deepEqual(hosts('curl https://example.com/a?b=1'), ['example.com'])
  assert.deepEqual(hosts('git clone ssh://git@example.org:22/x.git'), ['example.org'])
  assert.deepEqual(hosts('git fetch git://example.net/x && wget ftp://files.example.com/a'), ['example.net', 'files.example.com'])
  assert.deepEqual(hosts('git clone git@example.com:acme/widgets.git'), ['example.com'])
  assert.deepEqual(hosts('npm install --registry=https://registry.example.com/'), ['registry.example.com'])
  assert.deepEqual(hosts('curl "https://example.com/$PAGE"'), ['example.com'])
  assert.deepEqual(hosts('curl https://$HOST/x https://example.com$X'), [])
})

test('a scheme-less word is a host only for a fetcher and only when it clearly is one', () => {
  assert.deepEqual(hosts('curl example.com'), ['example.com'])
  assert.deepEqual(hosts('curl -sSL example.com/install'), ['example.com'])
  assert.deepEqual(hosts('wget localhost:3000/x'), ['localhost'])
  assert.deepEqual(hosts('ssh deploy@example.com uptime'), ['example.com'])
  assert.deepEqual(hosts('curl -o out.org https://example.com'), ['example.com'])
  assert.deepEqual(hosts('curl page.html notes.txt'), [])
  assert.deepEqual(hosts('cat example.com'), [])
  assert.deepEqual(hosts('echo git@example.com:a/b'), [])
})

test('a user name and password are never part of what is shown', () => {
  for (const line of [
    'curl https://jane:hunter2@example.com/a',
    'git clone https://ghp_abc123@example.com/a.git',
    'curl jane:hunter2@example.com',
    'curl https://jane:hun/ter2@example.com/a',
    'curl https://jane:hun#ter2@example.com/a',
    'curl "https://jane:p@ss@example.com/a"',
  ]) {
    const shown = JSON.stringify(reach(line))
    for (const secret of ['jane:', '"jane"', 'hunter2', 'hun', 'ter2', 'ghp_', 'p@ss', '"ss']) assert.ok(!shown.includes(secret), `${line} -> ${shown}`)
  }
  assert.deepEqual(hosts('curl https://jane:hunter2@example.com/a'), ['example.com'])
})

test('Windows paths are read as paths', () => {
  const windows: ReachGround = { cwd: 'C:\\Users\\jane\\widgets', home: 'C:\\Users\\jane', roots: ['C:\\Users\\jane\\widgets'] }
  const at = (line: string) => approvalReach(command(line, windows.cwd!), windows).folders
  assert.deepEqual(at('type C:\\Users\\jane\\other\\a.txt'), ['C:\\Users\\jane\\other'])
  assert.deepEqual(at('type ..\\other\\a.txt'), ['C:\\Users\\jane\\other'])
  assert.deepEqual(at('type c:\\users\\jane\\Widgets\\a.txt'), [])
  assert.deepEqual(at('dir /b /s'), [])
  assert.deepEqual(at('powershell.exe -Command "Get-Content C:\\Temp\\x\\a.txt"'), ['C:\\Temp\\x'])
})

test('a very long line is read to its end', () => {
  const line = `echo ${'a '.repeat(200_000)}"${'/x'.repeat(50_000)}" > /opt/x/y`
  const started = Date.now()
  assert.ok(folders(line).includes('/opt/x'))
  assert.ok(Date.now() - started < 3000)
  assert.deepEqual(folders(`ls ${'$('.repeat(5000)}`), [])
})

test('control characters stay in the name for the card to escape', () => {
  assert.deepEqual(folders('cat "/tmp/a\u202eb\u0007/c"'), ['/tmp/a\u202eb\u0007'])
  assert.deepEqual(hosts('curl https://exa\u0007mple.com/'), [])
})

test('a file change names the folders of its files, its move and the root it asks for', () => {
  const out = approvalReach({
    id: 'ask', sessionId: 's', requestedAt: 1, type: 'fileChange', options: [], grantRoot: '/opt/shared',
    changes: [
      { path: '../../outside/a.txt', kind: { type: 'update', movePath: '/Users/jane/moved/a.txt' }, diff: '' },
      { path: 'src/b.ts', kind: { type: 'add' }, diff: '' },
    ],
  } as unknown as Approval, ground)
  assert.deepEqual(out.folders, ['/Users/jane/outside', '/Users/jane/moved', '/opt/shared'])
})

test("a file tool's path and a fetch tool's address come from the item the request belongs to", () => {
  const permission = { id: 'ask', sessionId: 's', requestedAt: 1, type: 'permission', summary: 'Read notes', options: [] } as unknown as Approval
  const item = (tool: string, args: unknown) => ({ id: 'i', type: 'toolCall', tool, args, status: 'inProgress' }) as never
  assert.deepEqual(approvalReach(permission, ground, item('Read ../../outside/notes.txt', { file_path: '../../outside/notes.txt' })).folders, ['/Users/jane/outside'])
  assert.deepEqual(approvalReach(permission, ground, item('grep secret', { pattern: 'secret', path: '/Users/jane/other' })).folders, ['/Users/jane/other'])
  assert.deepEqual(approvalReach(permission, ground, item('Fetch', { url: 'https://jane:pw@example.com/a' })).hosts, ['example.com'])
  // A `path` on a tool that is no file tool is an argument, not a file.
  assert.deepEqual(approvalReach(permission, ground, item('call_api', { path: '/users/1' })).folders, [])
})

test("the desk's own questions are left alone", () => {
  const base = { id: 'ask', sessionId: 's', requestedAt: 1, type: 'permission', summary: 's', options: [] }
  for (const own of [{ gateway: true }, { asks: 'action' }, { browser: { kind: 'browser' } }, { networkAccess: { host: 'example.com' } }]) {
    const approval = { ...base, ...own, facts: [{ label: 'File', value: '/etc/x' }] } as unknown as Approval
    assert.deepEqual(approvalReach(approval, ground), { folders: [], hosts: [], runsOutside: null })
  }
})

test('outsideProject answers for one named path', () => {
  assert.equal(outsideProject('/etc', ground), true)
  assert.equal(outsideProject('src', ground), false)
  assert.equal(outsideProject('read and write everything', ground), false)
})
