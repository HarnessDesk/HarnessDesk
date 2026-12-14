import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as filesystem from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const execute = promisify(execFile)

/** Build and stage the helper and its canonical policy resource as one artifact. */
export async function buildMacControl({ platform = process.platform, arch = process.arch, required = false, run = execute, io = filesystem } = {}) {
  if (platform !== 'darwin') return
  if (!['arm64', 'x64'].includes(arch)) throw Error('Unsupported computer helper architecture.')
  const nativeArch = arch === 'x64' ? 'x86_64' : arch
  const source = resolve(root, 'packages/cordis-host/native/mac-control')
  const output = resolve(root, `packages/cordis-host/dist/native/darwin-${arch}/hd-mac-control`)
  const staged = output + '.' + process.pid + '.tmp'
  const resource = resolve(dirname(output), 'MacControl_MacControlCore.bundle')
  try {
    const args = ['build', '--package-path', source, '-c', 'release', '--arch', nativeArch]
    await run('swift', args, { timeout: 120000 })
    const { stdout } = await run('swift', [...args, '--show-bin-path'])
    const binary = resolve(stdout.trim(), 'hd-mac-control')
    const policy = resolve(stdout.trim(), 'MacControl_MacControlCore.bundle')
    if (!io.existsSync(binary)) throw Error('Native compiler did not produce computer helper output.')
    if (!io.existsSync(policy)) throw Error('Native compiler did not produce the computer policy resource.')
    const architecture = await run('lipo', ['-archs', binary])
    if (architecture.stdout.trim() !== nativeArch) throw Error('Native computer helper has the wrong architecture.')
    io.mkdirSync(dirname(output), { recursive: true })
    // In-place writes can leave the kernel using the previous signature of a running helper.
    io.copyFileSync(binary, staged)
    io.rmSync(resource, { force: true, recursive: true })
    io.cpSync(policy, resource, { recursive: true })
    io.chmodSync(staged, 0o755)
    io.renameSync(staged, output)
    return output
  } catch (error) {
    io.rmSync(staged, { force: true })
    io.rmSync(output, { force: true })
    io.rmSync(resource, { force: true, recursive: true })
    if (required) throw error
    console.error('Native computer helper unavailable; a compatible macOS Swift toolchain is required.')
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const at = process.argv.indexOf('--arch')
  await buildMacControl({ arch: at < 0 ? process.arch : process.argv[at + 1], required: process.argv.includes('--required') })
}
