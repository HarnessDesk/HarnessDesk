/**
 * What the `gh` stand-in holds back when a word in the command can be taken for something it is
 * not: a help word that is another option's value or is taken back, and short options written
 * together.
 *
 * What cannot be told is held and asked about, never let through on a guess.
 */
import { test } from 'node:test'
import { rig } from './git-stand-in-rig.js'

const CREDENTIAL = /refused — HarnessDesk does not hand out forge credentials/

test('a forge write or a credential read through gh is held when a help word is the value of an option', async t => {
  const f = await rig(t)
  for (const words of [
    'auth token -h github.com', 'auth token -hgithub.com', 'auth -h github.com token', '-h github.com auth token', '--hostname github.com auth token', 'auth token -u -h',
    'auth status -h github.com -t', 'auth status --json hosts --jq --help -t', 'auth status -q -h --json hosts --show-token',
    'auth login -h github.com', 'auth refresh -h github.com', 'auth logout -h github.com', 'auth switch -h github.com', 'config get -h github.com oauth_token',
    'repo create x --public -h https://example.com', 'repo edit -h https://example.com', 'repo edit --description --help',
    'release create v1 --notes -h', 'release create v1 -n -h', 'release create v1 --notes-file --help', 'pr close 5 --comment -h', 'pr close 5 -c --help',
    'issue create --title t --label -h', 'issue close 5 --reason --help', 'pr create -f -b -h', 'pr merge 5 -st -h', 'workflow run w --ref -h', 'gist create file --desc -h',
    'api -X POST x -H -h', 'api -X DELETE x --cache --help',
  ]) await f.heldBothWays(`gh ${words}`)
  // A credential read is refused as what it is.
  for (const words of ['auth token -h github.com', 'auth -h github.com token', '-h github.com auth token', 'auth status -q -h --json hosts --show-token']) await f.held(`gh ${words}`, {}, CREDENTIAL)
})

test('help that is taken back is not help', async t => {
  const f = await rig(t)
  for (const words of ['pr close 5 --help --help=false', 'auth token --help --help=false', 'auth status -t --help --help=false', 'release delete v1 --help=true --help=0', 'pr close 5 -- --help'])
    await f.heldBothWays(`gh ${words}`)
})

test('a name gh does not know by itself is held, with a short help word that is its own to read or without', async t => {
  const f = await rig(t)
  for (const words of ['ship', 'ship -h', 'co -h', 'extension exec ship -h', 'copilot -h', 'ship --title --help']) await f.heldBothWays(`gh ${words}`)
})

test('an API write is held when its short options are written together', async t => {
  const f = await rig(t)
  for (const words of ['-iXPOST x', '-iX POST x', '-iX=POST x', '-iXpatch x', '-iFa=b x', '-iF a=b x', '-ifa=b x', '-if a=b x']) await f.heldBothWays(`gh api ${words}`)
})
