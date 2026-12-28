import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { worktreeContents, worktreeKey } from '../src/worktree-contents.js'
import { tempDir } from './scratch.js'

// On macOS /usr/bin/git launches the developer-tool shim for every call. Use the same Git directly here.
if (process.platform === 'darwin') {
  const binary = execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  process.env.PATH = `${dirname(binary)}${delimiter}${process.env.PATH ?? ''}`
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** A real worktree of a project with a package at its root and one below it. */
const checkout = () => {
  const base = realpathSync(tempDir('hd-contents-')), repo = join(base, 'repo'), path = join(base, 'tree')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  const put = (at: string, file: string, text: string | Uint8Array = 'text\n'): void => {
    mkdirSync(dirname(join(at, file)), { recursive: true })
    writeFileSync(join(at, file), text)
  }
  for (const file of ['package.json', 'packages/one/package.json', 'native/Package.swift', 'crate/Cargo.toml']) put(repo, file)
  put(repo, '.gitignore', 'node_modules\ndist\nbuild/\n.build/\ntarget/\n.venv\n*.tsbuildinfo\n.DS_Store\n.env*\n*.log\nlogs/\noutput/\nsecret-stuff\n')
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'Start')
  git(repo, 'worktree', 'add', '-q', '-b', 'work', path)
  return { base, repo, path, put: (file: string, text?: string | Uint8Array) => put(path, file, text) }
}
const own = async (path: string): Promise<readonly string[]> => {
  const read = await worktreeContents(path)
  assert.equal(read.holds, 'own', JSON.stringify(read))
  return read.own
}

describe('what a worktree holds', { concurrency: 2 }, () => {
  test('packages and build output beside what makes them are all it holds', async () => {
    const { path, put } = checkout()
    for (const file of ['node_modules/a/index.js', 'dist/index.js', 'packages/one/node_modules/b/index.js', 'packages/one/build/index.js', 'packages/one/dist/deep/er/index.js.map',
      'native/.build/debug/app.o', 'crate/target/debug/app.d', '.venv/pyvenv.cfg', '.venv/bin/python', 'tsconfig.tsbuildinfo', 'packages/one/.DS_Store']) put(file)
    const read = await worktreeContents(path)
    assert.deepEqual({ ...read, output: [...read.output].sort() }, { holds: 'output', own: [], changed: [], repository: false, output: ['.venv/', 'crate/target/', 'dist/',
      'native/.build/', 'node_modules/', 'packages/one/.DS_Store', 'packages/one/build/', 'packages/one/dist/', 'packages/one/node_modules/', 'tsconfig.tsbuildinfo'] })
  })

  test('a clean worktree holds nothing', async () => {
    assert.deepEqual(await worktreeContents(checkout().path), { holds: 'output', output: [], own: [], changed: [], repository: false })
  })

  test('an .env is the person’s own wherever it is', async () => {
    for (const file of ['.env', '.env.local', 'packages/one/.env', 'dist/.env', 'packages/one/dist/deep/.env.production', 'packages/one/build/.ENV', 'native/.build/.env', 'crate/target/debug/.env', 'node_modules/.env']) {
      const { path, put } = checkout()
      put('node_modules/a/index.js'); put('dist/index.js'); put(file)
      assert.deepEqual(await own(path), [file], file)
    }
  })

  test('a log beside node_modules, an unknown name and a folder of output are named', async () => {
    const { path, put } = checkout()
    for (const file of ['node_modules/a/index.js', 'server.log', 'logs/today', 'output/picture.png', 'secret-stuff']) put(file)
    assert.deepEqual([...await own(path)].sort(), ['logs/', 'output/', 'secret-stuff', 'server.log'])
  })

  test('a folder with the right name and nothing beside it that makes it is the person’s own', async () => {
    for (const file of ['docs/node_modules/a.js', 'docs/dist/index.html', 'docs/build/index.html', '.build/a.o', 'target/a.d', 'packages/one/target/a.d', '.venv/bin/python']) {
      const { path, put } = checkout()
      put(file)
      assert.deepEqual(await own(path), [`${file.slice(0, file.lastIndexOf('/')).replace(/\/bin$/, '')}/`], file)
    }
  })

  test('keys, databases, installers, archives and repositories in build output are the person’s own', async () => {
    for (const file of ['App.dmg', 'App-1.2.PKG', 'app.ipa', 'app.apk', 'app.aab', 'setup.exe', 'setup.msi', 'site.zip', 'site.tar', 'site.tar.gz', 'site.tgz', 'app.AppImage',
      'server.pem', 'server.key', 'store.p12', 'root.crt', 'id_ed25519', 'data.sqlite', 'data.sqlite3-wal', 'data.db', 'vendor/.git/HEAD']) {
      const { path, put } = checkout()
      put('dist/index.js'); put(`dist/deep/${file}`)
      const names = await own(path)
      assert.deepEqual(names, [file.startsWith('vendor') ? 'dist/deep/vendor/' : `dist/deep/${file}`], file)
      assert.equal((await worktreeContents(path)).repository, file.startsWith('vendor'))
    }
    const { path, put } = checkout()
    git(path, 'init', '-q', '--bare', join(path, 'dist', 'mirror'))
    put('dist/index.js')
    assert.deepEqual(await own(path), ['dist/mirror/'])
  })

  test('settings, secrets, copies of a database, more archives and other repositories in build output are too', async () => {
    const files = ['env.local', 'prod.env', 'my-env.txt', 'env', 'apiKey.json', 'API_KEY', 'api-token.txt', 'client_secret.json', 'secrets.yaml', 'credentials', 'secrets/prod.txt',
      'data.sqlite.bak', 'data.db.old', 'data.db-journal.bak', 'data.sqlite3.2', 'site.7z', 'site.rar', 'site.gz', 'dump.sql.gz', 'site.xz', 'site.tar.xz']
    const { path, put } = checkout()
    put('dist/index.js')
    for (const file of files) put(`dist/deep/${file}`)
    for (const folder of ['crate/target/debug', 'native/.build', '.venv']) put(`${folder}/prod.env`)
    put('.venv/pyvenv.cfg'); put('.venv/notes.md'); put('.venv/todo.txt'); put('.venv/lib/notes.txt')
    assert.deepEqual([...await own(path)].sort(), [...files.map(file => `dist/deep/${file}`), '.venv/notes.md', '.venv/prod.env', '.venv/todo.txt', 'crate/target/debug/prod.env', 'native/.build/prod.env'].sort())
    for (const kind of ['.hg', '.svn']) for (const at of ['dist/clone', 'node_modules/a']) {
      const { path, put } = checkout()
      put('dist/index.js'); put(`${at}/${kind}/store`)
      const read = await worktreeContents(path)
      assert.deepEqual([read.own, read.repository], [[`${at}/`], true], `${at}/${kind}`)
    }
  })

  test('names that only look alike stay build output', async () => {
    const { path, put } = checkout()
    for (const file of ['dist/environment.js', 'dist/keyboard.js', 'dist/zip.js', 'dist/db.js', 'dist/index.js.gz', 'dist/HEAD', 'node_modules/lodash.zip/index.js',
      'dist/env.js', 'dist/env.d.ts', 'dist/token.js.map', 'dist/tokens.css', 'dist/keys/index.mjs', 'dist/icons/key.svg', 'dist/tokenizer.txt', 'dist/monkey.txt',
      'crate/target/debug/deps/env_logger-0123456789abcdef.d', 'crate/target/debug/deps/libenv_logger-0123456789abcdef.rlib',
      'crate/target/debug/.fingerprint/env_logger-0123456789abcdef/dep-lib-env_logger', 'crate/target/debug/incremental/token-1abc/s-1/dep-graph.bin',
      'native/.build/checkouts/secrets/Sources/Token.swift', '.venv/pyvenv.cfg', '.venv/lib/python3/site-packages/a/token.py', '.venv/lib/python3/site-packages/a/__pycache__/env.cpython-313.pyc']) put(file)
    assert.deepEqual((await worktreeContents(path)).own, [])
  })

  test('a line break in a name hides nothing', { skip: process.platform === 'win32' }, async () => {
    for (const name of ['server\nkey.pem', 'server\r.key', '.env\nlocal', 'data\n.sqlite', 'data\r\n.db-wal', 'id_rsa\n2', 'site\n.zip', 'api\ntoken']) for (const at of ['dist/deep', 'node_modules']) {
      if (at === 'node_modules' && name === 'api\ntoken') continue // Words are for build output: on top of the packages any name may be a package's.
      const { path, put } = checkout()
      put('dist/index.js'); put(`${at}/${name}`)
      assert.deepEqual(await own(path), [`${at}/${name}`])
    }
  })

  test('a folder Git may not open is not an answer: Git leaves it out and only warns', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
    const { path, put } = checkout()
    put('private/mine.txt'); chmodSync(join(path, 'private'), 0)
    t.after(() => chmodSync(join(path, 'private'), 0o755))
    const read = await worktreeContents(path)
    assert.equal(read.holds, 'unknown')
    assert.match(read.reason!, /^Git could not read all of it \(could not open directory 'private\/'/)
    await assert.rejects(worktreeKey(path), /private/)
  })

  test('a folder that was moved aside is read by its new path and Git’s entry, which keeps the old one', async () => {
    const { base, repo, path, put } = checkout(), folder = join(base, 'aside'), entry = join(repo, '.git', 'worktrees', 'tree')
    put('dist/index.js')
    // Git keeps this one for a path, and warns at another.
    git(path, 'update-index', '--untracked-cache'); git(path, 'status')
    const before = await worktreeKey(path)
    renameSync(path, folder)
    assert.equal((await worktreeContents({ folder, entry })).holds, 'output')
    assert.equal(await worktreeKey({ folder, entry }), before, 'the same files are the same after a rename')
    writeFileSync(join(folder, 'package.json'), 'edited')
    assert.deepEqual((await worktreeContents({ folder, entry })).changed, ['package.json'])
    assert.equal(readFileSync(join(entry, 'gitdir'), 'utf8').trim(), join(path, '.git'))
  })

  test('what somebody looked at is told from what is there now, in build output too', async () => {
    const { path, put } = checkout()
    put('dist/index.js'); put('dist/deep/a.js'); put('node_modules/a/index.js'); put('dist/clone/.git/HEAD'); put('dist/clone/src/a.txt')
    let key = await worktreeKey(path)
    assert.equal(await worktreeKey(path), key)
    for (const [file, text] of [['dist/report.md', 'mine'], ['dist/deep/a.js', 'edited'], ['dist/clone/src/b.txt', 'mine'], ['node_modules/notes.md', 'mine'], ['notes.md', 'mine']] as const) {
      put(file, text)
      const now = await worktreeKey(path)
      assert.notEqual(now, key, file)
      key = now
    }
  })

  test('work saved while the build output is gone through is seen', async t => {
    const { path, put } = checkout()
    put('dist/index.js')
    const real = fsPromises.readdir as unknown as (...args: unknown[]) => Promise<unknown>
    t.mock.method(fsPromises, 'readdir', async (...args: unknown[]) => {
      if (String(args[0]).endsWith(`${path}/dist`)) put('package.json', 'saved meanwhile')
      return real(...args)
    })
    assert.deepEqual((await worktreeContents(path)).changed, ['package.json'])
  })

  test('node_modules is looked at on top: a repository or a patch being written there is the person’s own', async () => {
    for (const [file, name] of [['node_modules/.pnpm_patches/a@1/index.js', 'node_modules/.pnpm_patches/'], ['node_modules/.git/HEAD', 'node_modules/'],
      ['node_modules/a/.git/HEAD', 'node_modules/a/'], ['node_modules/@acme/a/.git', 'node_modules/@acme/a/']] as const) {
      const { path, put } = checkout()
      put('node_modules/b/index.js'); put(file)
      assert.deepEqual(await own(path), [name])
    }
  })

  test('the known limit: an .env deep inside node_modules is not seen', async () => {
    const { path, put } = checkout()
    put('node_modules/a/deep/.env')
    assert.equal((await worktreeContents(path)).holds, 'output')
  })

  test('a linked node_modules or dist is only a link, and nothing at its other end is read', async () => {
    const { base, path } = checkout()
    for (const name of ['node_modules', 'dist']) {
      mkdirSync(join(base, `real-${name}`)); writeFileSync(join(base, `real-${name}`, '.env'), 'kept')
      symlinkSync(join(base, `real-${name}`), join(path, name), 'junction')
    }
    const read = await worktreeContents(path)
    assert.equal(read.holds, 'output', JSON.stringify(read))
    // An environment is known by the file in it, and a link is not followed to find it.
    symlinkSync(join(base, 'real-dist'), join(path, '.venv'), 'junction')
    assert.deepEqual(await own(path), ['.venv'])
  })

  test('what Swift writes for itself in .build is build output, and any other database there is not', async () => {
    const { path, put } = checkout()
    for (const file of ['build.db', 'arm64-apple-macosx/build.db', 'out/Intermediates.noindex/XCBuildData/build.db', 'out/Intermediates.noindex/app.build/Debug/app.xcent.der']) put(`native/.build/${file}`)
    assert.equal((await worktreeContents(path)).holds, 'output')
    put('native/.build/notes/build.db'); put('dist/build.db')
    assert.deepEqual([...await own(path)].sort(), ['dist/build.db', 'native/.build/notes/build.db'])
  })

  test('a file in .venv that is exactly what a package installed is a package’s, and an edited one is the person’s own', async () => {
    const { path, put } = checkout(), site = '.venv/lib/python3/site-packages'
    put('.venv/pyvenv.cfg'); put(`${site}/certs/cacert.pem`, 'as installed')
    put(`${site}/certs-1.dist-info/RECORD`, `certs/cacert.pem,sha256=${createHash('sha256').update('as installed').digest('base64url')},12\n`)
    assert.equal((await worktreeContents(path)).holds, 'output')
    put(`${site}/certs/cacert.pem`, 'with my own certificate')
    assert.deepEqual(await own(path), [`${site}/certs/cacert.pem`])
  })

  test('uncommitted and untracked files are changes', async () => {
    const { path, put } = checkout()
    put('package.json', 'edited'); put('new.txt')
    const read = await worktreeContents(path)
    assert.equal(read.holds, 'own')
    assert.deepEqual([...read.changed].sort(), ['new.txt', 'package.json'])
  })

  test('what Git does not report is found: a repository in a tracked folder, a file it was told not to look at', async () => {
    const { path, put } = checkout()
    git(path, 'init', '-q', join(path, 'packages', 'one'))
    assert.deepEqual(await own(path), ['packages/one/'])
    rmSync(join(path, 'packages', 'one', '.git'), { recursive: true })
    for (const flag of ['assume-unchanged', 'skip-worktree']) {
      git(path, 'update-index', `--${flag}`, 'package.json')
      put('package.json', 'my local value')
      assert.deepEqual(await own(path), ['package.json'], flag)
      git(path, 'update-index', `--no-${flag}`, 'package.json')
    }
  })

  test('a submodule with files in it is the person’s own, an empty one is not', async () => {
    const { repo, path, put } = checkout()
    git(path, 'update-index', '--add', '--cacheinfo', `160000,${git(repo, 'rev-parse', 'HEAD')},vendor`)
    git(path, 'commit', '-qm', 'Add a submodule')
    mkdirSync(join(path, 'vendor'), { recursive: true })
    assert.equal((await worktreeContents(path)).holds, 'output')
    put('vendor/notes.txt')
    assert.deepEqual(await own(path), ['vendor/'])
    rmSync(join(path, 'vendor', 'notes.txt'))
    // Taken out again, its repository stays in Git's entry for the worktree, and would go with it.
    git(repo, 'init', '-q', '--bare', join(repo, '.git', 'worktrees', 'tree', 'modules', 'vendor'))
    assert.deepEqual(await own(path), ['vendor/'])
  })

  test('a read that fails is not an answer', async t => {
    const { path, put } = checkout()
    put('dist/index.js'); put('dist/private/index.js')
    const real = fsPromises.readdir as unknown as (...args: unknown[]) => Promise<unknown>
    t.mock.method(fsPromises, 'readdir', async (...args: unknown[]) => {
      if (String(args[0]).endsWith('private')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES', path: args[0] })
      return real(...args)
    })
    const read = await worktreeContents(path)
    assert.equal(read.holds, 'unknown')
    assert.equal(read.reason, 'dist/private could not be read')
  })

  test('a folder nobody may open is not an answer either', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
    const { path, put } = checkout()
    put('dist/private/.env')
    chmodSync(join(path, 'dist', 'private'), 0o000)
    t.after(() => chmodSync(join(path, 'dist', 'private'), 0o700))
    assert.equal((await worktreeContents(path)).holds, 'unknown')
  })

  test('a time limit reached, or no worktree there, is not an answer', async () => {
    const { base, path, put } = checkout()
    put('dist/index.js')
    assert.deepEqual(await worktreeContents(path, { deadlineMs: 0 }), { holds: 'unknown', output: [], own: [], changed: [], repository: false, reason: 'its files could not be read in time' })
    assert.equal((await worktreeContents(base)).holds, 'unknown')
  })

  test('a packed app in build output is a file, not a folder to look through', () => {
    const { path, put } = checkout()
    put('dist/app.asar', 'packed')
    const said = execFileSync(process.execPath, ['--require', fileURLToPath(new URL('../../test/fixtures/asar-fs.cjs', import.meta.url)), '--input-type=module', '--eval', `
      import { worktreeContents } from '${new URL('../src/worktree-contents.js', import.meta.url).href}'
      console.log(JSON.stringify(await worktreeContents(${JSON.stringify(path)})))`], { encoding: 'utf8' })
    assert.deepEqual(JSON.parse(said), { holds: 'output', output: ['dist/'], own: [], changed: [], repository: false })
    assert.ok(existsSync(join(path, 'dist', 'app.asar')) && readFileSync(join(path, 'dist', 'app.asar'), 'utf8') === 'packed')
  })
})
