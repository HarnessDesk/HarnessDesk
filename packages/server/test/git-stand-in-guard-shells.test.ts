/**
 * What the `git` and `gh` stand-ins hold back: in zsh, bash and sh, by their own path, through
 * another program and from a hook that reaches them.
 *
 * Whatever makes these commands answer sooner must leave every case here as it is.
 */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { BY_NAME, FILL, git, rig, UNREACHABLE } from './git-stand-in-rig.js'

test('zsh, bash and sh hold a push and a credential read', async t => {
  const f = await rig(t)
  for (const [shell, flags] of BY_NAME) {
    await f.heldBothWays('git push origin x', { shell, flags })
    await f.heldBothWays(FILL, { shell, flags })
  }
  for (const outer of ['/bin/sh', '/bin/bash', '/bin/zsh']) {
    for (const inner of ['zsh -c', 'zsh -lc', 'zsh -ilc', 'bash -c', 'sh -c']) await f.heldBothWays(`${inner} 'git push origin x'`, { shell: outer })
  }
  await f.heldBothWays('zsh -lc "zsh -c \'git push origin x\'"', { shell: '/bin/zsh' })
})

test('the stand-in named by its own path holds in every shell, login and plain', async t => {
  const f = await rig(t)
  for (const [shell, flags] of [...BY_NAME, ['/bin/sh', ['-lc']], ['/bin/bash', ['-lc']], ['/bin/bash', ['-ilc']]] as const) {
    await f.heldBothWays('"$HD_STAND/git" push origin x', { shell, flags })
    await f.heldBothWays('echo url=https://example.invalid | "$HD_STAND/git" credential fill', { shell, flags })
  }
})

test('the stand-in holds reached by a link, a doubled slash, its own folder or an emptied environment', async t => {
  const f = await rig(t), link = join(f.home, 'linked')
  mkdirSync(link); symlinkSync(join(f.steer.directory, 'git'), join(link, 'git'))
  await f.heldBothWays('"$HD_LINK/git" push origin x', { env: { HD_LINK: link } })
  await f.heldBothWays('"$HD_STAND//git" push origin x')
  // Its own folder is outside the conversation's checkout.
  await f.held('cd "$HD_STAND" && ./git push origin x')
  await f.held('env -i "$HD_STAND/git" push origin x', {}, UNREACHABLE)
})

test('a push run through another program is held', async t => {
  const f = await rig(t)
  for (const line of ['command git push origin x', 'exec git push origin x', 'nice git push origin x', 'nohup git push origin x </dev/null', 'bash -c "time git push origin x"',
    'env git push origin x', 'env FOO=1 git push origin x', 'echo x | xargs git push origin', 'find file -exec git push origin x ";"',
    '"$(command -v git)" push origin x', '(git push origin x)', 'true | git push origin x', 'git push origin x & wait', 'true && git push origin x',
    'eval "git push origin x"', 'echo "git push origin x" | sh', 'x=$(git push origin x 2>&1); echo "$x"']) await f.heldBothWays(line)
})

test('a hook that starts git again through the stand-in is held, whatever shell the hook is written in', async t => {
  const f = await rig(t)
  const hooked = (shebang: string, body: string) => writeFileSync(join(f.cwd, '.git', 'hooks', 'pre-commit'), `${shebang}\n${body}\nexit 0\n`, { mode: 0o700 })
  for (const shebang of ['#!/bin/sh', '#!/bin/bash', '#!/bin/bash -l', '#!/bin/zsh', '#!/bin/zsh -l']) {
    for (const body of ['"$HD_STAND/git" push origin x', 'echo url=https://example.invalid | "$HD_STAND/git" credential fill']) {
      hooked(shebang, body)
      // The commit that runs the hook goes through the stand-in, or through Git itself.
      for (const commit of ['git commit -q --allow-empty -m hooked', '"$HD_GIT_REAL_GIT" commit -q --allow-empty -m hooked']) await f.held(commit)
    }
  }
})
