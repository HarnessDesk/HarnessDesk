import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, type Stats } from 'node:fs'
import fsPromises from 'node:fs/promises'
import { createServer } from 'node:net'
import { delimiter, dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { whyKept, worktreeContents, worktreeKey } from '../src/worktree-contents.js'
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
  return { base, repo, path, put: (file: string, text: string | Uint8Array = 'made here\n') => put(path, file, text) }
}
/** A package's own list of the files it installed. */
const installed = (files: readonly (readonly [string, string])[]): string => files.map(([file, text]) =>
  `${file.includes(',') ? `"${file}"` : file},sha256=${createHash('sha256').update(text).digest('base64url')},${Buffer.byteLength(text)}\n`).join('')
/** What an installer writes to start an environment, for the one in this worktree. */
const activate = (path: string, prompt = ''): string => readFileSync(fileURLToPath(new URL('../../test/fixtures/activate.txt', import.meta.url)), 'utf8')
  .replace('@PATH@', join(path, '.venv')).replaceAll('@PROMPT@', prompt)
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
    assert.deepEqual([...await own(path)].sort(), [...files.map(file => `dist/deep/${file}`), '.venv/lib/notes.txt', '.venv/notes.md', '.venv/prod.env', '.venv/todo.txt', 'crate/target/debug/prod.env', 'native/.build/prod.env'].sort())
    for (const kind of ['.hg', '.svn']) for (const at of ['dist/clone', 'node_modules/a']) {
      const { path, put } = checkout()
      put('dist/index.js'); put(`${at}/${kind}/store`)
      const read = await worktreeContents(path)
      assert.deepEqual([read.own, read.repository], [[`${at}/`], true], `${at}/${kind}`)
    }
  })

  test('names that only look alike stay build output', async () => {
    const { path, put } = checkout()
    for (const file of ['dist/environment.js', 'dist/keyboard.js', 'dist/zip.js', 'dist/db.js', 'dist/index.js.gz', 'node_modules/lodash.zip/index.js',
      'crate/target/debug/deps/env_logger-0123456789abcdef.d', 'crate/target/debug/deps/libenv_logger-0123456789abcdef.rlib',
      'crate/target/debug/.fingerprint/env_logger-0123456789abcdef/dep-lib-env_logger', 'crate/target/debug/incremental/token-1abc/s-1/dep-graph.bin',
      'native/.build/checkouts/secrets/Sources/Token.swift', '.venv/pyvenv.cfg', '.venv/lib/python3/site-packages/a/token.py', '.venv/lib/python3/site-packages/a/__pycache__/env.cpython-313.pyc']) put(file)
    put('.venv/lib/python3/site-packages/a-1.dist-info/RECORD', installed([['a/token.py', 'made here\n']]))
    assert.deepEqual((await worktreeContents(path)).own, [])
  })

  test('in a build folder only the kinds of file a build writes go unasked', async () => {
    const { repo, path, put } = checkout()
    const mine = ['env.js', 'secrets.js', '.env.js.gz', 'passwords.txt', '.npmrc', '.netrc', '.pgpass', 'service-account.json', 'apikey.txt', 'accessToken.json', 'credentials/aws.d', 'keys.map', 'secret.html',
      'results.csv', 'notes.md', 'notes.txt', 'screen.png', 'talk.mp4', 'todo', 'config.yml', 'my-script.sh', 'HEAD']
    const built = ['index.js', 'index.d.ts.map', 'style.css', 'index.html', 'manifest.json', 'app.wasm', 'font.woff2', 'icon-a1B2c3D4.png', 'data-a1B2c3D4.json', 'main.js.LICENSE.txt', '.gitkeep', 'copied.yml', 'logo.png']
    for (const [file, text] of [['src/copied.yml', 'as it is'], ['src/logo.png', 'a picture'], ['src/index.html', 'a page']] as const) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); put(file, text) }
    git(path, 'add', 'src'); git(path, 'commit', '-qm', 'Add files that are copied')
    for (const file of [...mine, ...built]) put(`dist/${file}`, file === '.gitkeep' ? '' : file === 'copied.yml' ? 'as it is' : /\.png$/.test(file) && file !== 'screen.png' ? 'a picture' : file.startsWith('data-') ? 'as it is' : 'text')
    assert.deepEqual([...await own(path)].sort(), mine.map(file => `dist/${file}`).sort())
    put('dist/copied.yml', 'with my own value')
    assert.ok((await own(path)).includes('dist/copied.yml'))
    for (const file of ['crate/target/debug/results.csv', 'crate/target/debug/passwords.txt', 'native/.build/release/results.csv', 'native/.build/token.txt']) {
      const { path, put } = checkout()
      put(file)
      assert.deepEqual(await own(path), [file])
    }
  })

  test('a name that says secret goes out of a build folder only when a source of that name is tracked', async () => {
    const { path, put } = checkout()
    const sources = ['src/token.ts', 'src/env.ts', 'src/theme/tokens.scss', 'src/keys/index.ts', 'src/icons/key.svg', 'native/Sources/Token.swift']
    for (const file of sources) put(file)
    git(path, 'add', 'src', 'native'); git(path, 'commit', '-qm', 'Add sources')
    for (const file of ['token.js', 'token.js.map', 'token.d.ts', 'env.d.ts', 'env.d.ts.map', 'assets/env-a1B2c3D4.js', 'token.3f2a9c1b.js.gz', 'tokens.css', 'keys/index.mjs', 'icons/key.svg']) put(`dist/${file}`)
    put('native/.build/debug/App.build/Token.swiftdeps'); put('native/.build/debug/App.build/Token.swift.o')
    assert.deepEqual((await worktreeContents(path)).own, [])
    for (const file of ['secrets.js', 'keys/prod.js', 'token.txt', 'env.json', 'token.js']) put(`dist/${file}`, 'another text\n')
    assert.deepEqual([...await own(path)].sort(), ['dist/env.json', 'dist/keys/prod.js', 'dist/secrets.js', 'dist/token.txt'])
    git(path, 'rm', '-q', 'src/token.ts'); git(path, 'commit', '-qm', 'Take the source away')
    assert.ok((await own(path)).includes('dist/token.js'))
  })

  test('what Swift and Cargo write in their own places goes, whatever it is called', async () => {
    const { path, put } = checkout()
    for (const file of ['native/.build/out/v5/records/1I/SecKey.h-10DRJMOZ2M01I', 'native/.build/index/store/v5/units/Token.o-1ABC', 'native/.build/out/Intermediates.noindex/XCBuildData/a.xcbuilddata/attachments/509bef0a',
      'native/.build/out/CompilationCache.noindex/generic/v1.1/data.v1', 'native/.build/out/ExplicitPrecompiledModules/SecurityToken-1ABC.pcm', 'native/.build/debug.yaml', 'native/.build/workspace-state.json', 'native/.build/CACHEDIR.TAG', 'native/.build/.lock',
      'crate/target/debug/build/secrets-0123456789abcdef/out/token.rs', 'crate/target/debug/build/secrets-0123456789abcdef/stderr', 'crate/target/debug/libsecrets.rlib', 'crate/target/debug/libsecrets.d', 'crate/target/.rustc_info.json', 'crate/target/CACHEDIR.TAG', 'crate/target/debug/.cargo-lock']) put(file)
    put('crate/target/debug/key-tool'); put('crate/target/debug/key-tool.d'); chmodSync(join(path, 'crate/target/debug/key-tool'), 0o755)
    assert.deepEqual((await worktreeContents(path)).own, [])
  })

  test('a file on top of node_modules is no package', async () => {
    const { path, put } = checkout()
    for (const file of ['.package-lock.json', '.modules.yaml', '.yarn-integrity', 'a/index.js']) put(`node_modules/${file}`)
    assert.equal((await worktreeContents(path)).holds, 'output')
    put('node_modules/notes.txt'); put('node_modules/.npmrc')
    assert.deepEqual([...await own(path)].sort(), ['node_modules/.npmrc', 'node_modules/notes.txt'])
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
    for (const [file, text] of [['dist/report.md', 'mine'], ['dist/deep/a.js', 'edited'], ['dist/clone/src/b.txt', 'mine'], ['node_modules/notes.md', 'mine'], ['node_modules/@acme/new/index.js', 'mine'], ['node_modules/@acme/newer/index.js', 'mine'], ['notes.md', 'mine']] as const) {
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

  test('in .venv only what an installer wrote goes', async () => {
    const { path, put } = checkout(), site = '.venv/lib/python3.14/site-packages', script = '#!/bin/sh\n'
    for (const file of ['pyvenv.cfg', 'CACHEDIR.TAG', 'bin/python3.14']) put(`.venv/${file}`)
    put('.venv/bin/activate', activate(path)); put('.venv/.gitignore', '# made by the tool\n*\n'); put('.venv/.lock', '')
    for (const file of ['a/data.csv', 'a/notes.md', 'a/config.json', '../../../bin/tool', '../../../share/a/one, two.md', '../../../include/site/a.h']) put(`${site}/${file}`, script)
    put(`${site}/a-1.dist-info/RECORD`, `${installed(['a/data.csv', 'a/notes.md', 'a/config.json', '../../../bin/tool', '../../../share/a/one, two.md', '../../../include/site/a.h'].map(file => [file, script]))}a-1.dist-info/RECORD,,\n`)
    const read = await worktreeContents(path)
    assert.equal(read.holds, 'output', JSON.stringify(read))
    const mine = ['analysis.ipynb', 'data.csv', 'scratch.py', 'work/thesis.docx', 'bin/deploy.sh', 'bin/postactivate', 'src/mine/app.py', 'lib/python3.14/site-packages/mine/app.py', 'lib/python3.14/site-packages/a/extra.py', 'share/notes.md']
    for (const file of mine) put(`.venv/${file}`)
    // As large as before, and written in the same moment as the package's own list.
    put(`${site}/a-1.dist-info/RECORD`, `${installed([['a/data.csv', script], ['a/notes.md', script], ['../../../bin/tool', '#!/bin/zz\n'], ['a/config.json', script], ['../../../share/a/one, two.md', script], ['../../../include/site/a.h', script]])}`)
    put('.venv/bin/tool', '#!/bin/xy\n')
    assert.deepEqual([...await own(path)].sort(), [...mine, 'bin/tool'].map(file => `.venv/${file}`).sort())
  })

  test('an activate file goes only when it is what an installer writes, whenever it was written', async () => {
    const { path, put } = checkout(), script = activate(path)
    put('.venv/pyvenv.cfg'); put('.venv/bin/activate', script)
    assert.equal((await worktreeContents(path)).holds, 'output')
    put('.venv/bin/activate', script.replaceAll('\n', '\r\n'))
    assert.equal((await worktreeContents(path)).holds, 'output')
    // With a prompt that the environment tells itself, as each of the two installers writes it there.
    put('.venv/bin/activate', activate(path, 'acme'))
    assert.deepEqual(await own(path), ['.venv/bin/activate'])
    for (const told of ['acme', "'acme'"]) {
      put('.venv/pyvenv.cfg', `home = /placeholder\nprompt = ${told}\n`)
      assert.equal((await worktreeContents(path)).holds, 'output', told)
    }
    put('.venv/pyvenv.cfg')
    // Changed in the same moment, made for another folder, or written by something nobody here knows.
    for (const text of [`${script}export API_KEY=placeholder\n`, script.replace("alias pydoc", "export API_KEY=placeholder; alias pydoc"), activate('/another/place'), 'made here\n']) {
      put('.venv/bin/activate', text)
      assert.deepEqual(await own(path), ['.venv/bin/activate'])
    }
    put('.venv/bin/activate', script); put('.venv/bin/activate.fish')
    assert.deepEqual(await own(path), ['.venv/bin/activate.fish'])
  })

  test('a file a package lists goes by its content, and one listed without its content is named', async () => {
    const { path, put } = checkout(), site = '.venv/lib/python3.14/site-packages'
    put('.venv/pyvenv.cfg'); put(`${site}/a/code.py`, 'one = 1\n'); put(`${site}/a/settings.toml`, 'a = 1\n')
    put(`${site}/a-1.dist-info/RECORD`, installed([['a/code.py', 'one = 1\n'], ['a/settings.toml', 'a = 1\n']]))
    assert.equal((await worktreeContents(path)).holds, 'output')
    put(`${site}/a/code.py`, 'one = 2\n'); put(`${site}/a/mine.py`, 'x')
    put(`${site}/a-1.dist-info/RECORD`, `${installed([['a/code.py', 'one = 1\n'], ['a/settings.toml', 'a = 1\n']])}a/mine.py,,\n`)
    assert.deepEqual([...await own(path)].sort(), [`${site}/a/code.py`, `${site}/a/mine.py`])
  })

  test('a page goes only with a page of that name, or the same content, in Git', async () => {
    const { path, put } = checkout()
    for (const file of ['src/index.ts', 'scripts/report.py', 'src/Card.vue', 'src/logo.svg', 'docs/guide.html', 'pages/start.astro', 'views/terms.html.ejs', 'src/copied.html']) put(file, `source of ${file}`)
    git(path, 'add', '-A'); git(path, 'commit', '-qm', 'Add sources')
    for (const file of ['dist/guide.html', 'dist/deep/start.html', 'dist/terms.html', 'crate/target/doc/one/index.html']) put(file)
    put('dist/another-name.html', 'source of src/copied.html')
    const read = await worktreeContents(path)
    assert.equal(read.holds, 'output', JSON.stringify(read))
    const mine = ['dist/index.html', 'dist/mockup/index.html', 'build/report/index.html', 'dist/report.html', 'dist/Card.html', 'dist/logo.htm']
    for (const file of mine) put(file, '<h1>drawn by hand</h1>')
    assert.deepEqual([...await own(path)].sort(), mine.sort())
  })

  test('JSON, pictures and pages in build output go only when it is known where they come from', async () => {
    const { path, put } = checkout()
    put('src/state.json', '{"a":1}'); put('src/logo.png', 'a picture'); put('src/sign.svg', '<svg/>'); put('index.html', '<p>'); git(path, 'add', '-A'); git(path, 'commit', '-qm', 'Add what is copied')
    for (const file of ['package.json', 'manifest.json', '.vite/manifest.json', 'asset-manifest.json', 'app.webmanifest', 'index.js.map', 'a.tsbuildinfo', 'index.html']) put(`dist/${file}`)
    put('dist/deep/state-B2c3D4e5.json', '{"a":1}'); put('dist/logo-a1B2c3D4.png', 'a picture'); put('dist/other-name.svg', '<svg/>'); put('dist/state.json', '{"a":1}'); put('dist/state.json.gz')
    put('native/.build/workspace-state.json'); put('native/.build/debug/description.json'); put('crate/target/.rustc_info.json')
    const read = await worktreeContents(path)
    assert.equal(read.holds, 'output', JSON.stringify(read))
    const mine = ['dist/storageState.json', 'dist/results.json', 'dist/data-a1B2c3D4.json', 'dist/screen-1280x720.png', 'dist/IMG-20261224.jpg', 'dist/sketch-Final2026.svg', 'dist/report.html',
      'native/.build/results.json', 'crate/target/results.json', 'crate/target/report.html']
    for (const file of mine) put(file, 'mine')
    assert.deepEqual([...await own(path)].sort(), mine.sort())
  })

  test('uncommitted and untracked files are changes', async () => {
    const { path, put } = checkout()
    put('package.json', 'edited'); put('new.txt')
    const read = await worktreeContents(path)
    assert.equal(read.holds, 'own')
    assert.deepEqual([...read.changed].sort(), ['new.txt', 'package.json'])
  })

  test('an .env, a key or a database in a new folder is named, ahead of the folder', async () => {
    const { path, put } = checkout()
    for (const file of ['config/app/.env', 'config/server.key', 'config/notes.md', 'logs/data.sqlite', 'logs/today', 'logs/node_modules/a/.env']) put(file)
    const read = await worktreeContents(path)
    assert.deepEqual([[...read.changed].sort(), read.own], [['config/', 'config/server.key'], ['config/app/.env', 'logs/', 'logs/data.sqlite']])
    assert.equal(whyKept(read), 'it has changes that are not committed: config/server.key and config/. It also holds config/app/.env, logs/data.sqlite and logs/')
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

  /** Folders in folders, and nothing else. */
  const hollow = (path: string, ...folders: string[]): void => { for (const folder of folders) for (const below of ['one', 'two/deep', 'three']) mkdirSync(join(path, folder, below), { recursive: true }) }

  test('a folder with nothing but folders in it, however deep, does not keep a worktree and is not named', async () => {
    const { repo, path, put } = checkout(), places = ['output', 'packages/one/logs', 'dist/.env.d', 'node_modules/.pnpm_patches', 'node_modules/.env', 'vendor']
    git(path, 'update-index', '--add', '--cacheinfo', `160000,${git(repo, 'rev-parse', 'HEAD')},vendor`); git(path, 'commit', '-qm', 'Add a submodule')
    put('dist/index.js'); hollow(path, ...places)
    assert.match(git(path, 'status', '--porcelain', '--ignored=matching'), /^!! output\/$/m)
    assert.deepEqual(await worktreeContents(path), { holds: 'output', output: ['dist/', 'node_modules/'], own: [], changed: [], repository: false })
    // One file or one link at the bottom, and it is the person's own as before.
    for (const place of places) for (const kind of ['file', 'link']) {
      const at = join(path, place, 'two/deep/x')
      if (kind === 'file') writeFileSync(at, ''); else symlinkSync(join(path, 'nowhere'), at)
      const named = place.endsWith('.env') ? place : `${place}/`
      assert.deepEqual(await own(path), [named], `${place}, ${kind}`)
      rmSync(at)
    }
    assert.equal((await worktreeContents(path)).holds, 'output')
  })

  test('a folder that cannot be read, or with a socket or another disk in it, is not an empty one', { skip: process.platform === 'win32' }, async t => {
    const { path } = checkout(), deep = join(path, 'output/two/deep')
    hollow(path, 'output')
    const server = createServer()
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(join(deep, 's'), resolve) })
    try { assert.deepEqual(await own(path), ['output/']) } finally { await new Promise(resolve => server.close(resolve)) }
    assert.equal((await worktreeContents(path)).holds, 'output')
    // The list of mounts comes first. This is for a system that has none.
    const real = fsPromises.lstat as (...args: unknown[]) => Promise<Stats>
    const mounted = t.mock.method(fsPromises, 'lstat', async (...args: unknown[]) => { const info = await real(...args); if (String(args[0]) === deep) info.dev++; return info })
    assert.deepEqual(await own(path), ['output/'])
    mounted.mock.restore()
    if (process.getuid?.() === 0) return
    chmodSync(deep, 0o000)
    try { assert.notEqual((await worktreeContents(path)).holds, 'output') } finally { chmodSync(deep, 0o700) }
  })

  test('a file saved in an empty folder while the build output is gone through is seen', async t => {
    const { path, put } = checkout()
    put('dist/index.js'); hollow(path, 'output')
    const real = fsPromises.readdir as unknown as (...args: unknown[]) => Promise<unknown>
    let saved = false
    t.mock.method(fsPromises, 'readdir', async (...args: unknown[]) => {
      if (!saved && String(args[0]) === join(path, 'dist')) { saved = true; put('output/two/deep/notes.md') }
      return real(...args)
    })
    assert.deepEqual(await own(path), ['output/'])
    assert.equal(saved, true)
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
    assert.deepEqual(await worktreeContents(path, { deadlineMs: 0 }), { holds: 'unknown', output: [], own: [], changed: [], repository: false, reason: 'its files could not be read in time', late: true })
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
