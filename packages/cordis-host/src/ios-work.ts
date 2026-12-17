import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { runDevice } from './device-exec.js'

export interface LogQuery {
  bundleId: string
  process?: string
  filter?: string
  level?: 'default' | 'info' | 'debug' | 'error' | 'fault'
  since?: string
  lines?: number
}
const checkBundle = (id: string) => {
  if (typeof id !== 'string' || !/^[\w][\w.-]{0,254}$/.test(id)) throw new Error('Give an app bundle identifier.')
}

export async function appLog(run: typeof runDevice, query: LogQuery, udid: string) {
  const { bundleId, process, filter = '', level = 'default', since = '5m', lines = 100 } = query
  checkBundle(bundleId)
  if (process !== undefined && !/^[\w .+-]{1,128}$/.test(process)) throw new Error('Give the app process name.')
  if (!/^[1-9]\d{0,2}[smh]$/.test(since) || !['default','debug','info','error','fault'].includes(level) ||
      typeof filter !== 'string' || filter.length > 512 || !Number.isInteger(lines) || lines < 1 || lines > 1000)
    throw new Error('Choose a log level, a recent duration such as 5m and 1–1000 lines.')
  const app = `subsystem == "${bundleId}"` + (process ? ` OR process == "${process}"` : '')
  const predicate = level === 'error' || level === 'fault' ? `(${app}) AND messageType == "${level}"` : app
  const flags = level === 'debug' ? ['--info', '--debug'] : level === 'info' ? ['--info'] : []
  const { stdout } = await run('xcrun', ['simctl', 'spawn', udid, 'log', 'show', '--style', 'compact', '--last', since, '--predicate', predicate, ...flags],
    { what: 'Reading app logs', timeoutMs: 30000 })
  return stdout.split(/\r?\n/).filter(line => line && !/^(Timestamp\s+|Filtering the log data|Log\s+-)/.test(line) && line.includes(filter))
    .slice(-lines).map(line => line.slice(0, 4096)).join('\n').slice(-65536)
}

interface Incident {
  procPath?: string
  bundleInfo?: { CFBundleIdentifier?: string }
  exception?: { type?: string; signal?: string; codes?: string }
  faultingThread?: number
  threads?: { triggered?: boolean; frames?: { symbol?: string; imageOffset?: number }[] }[]
}

function summary(text: string, bundle: string, udid: string) {
  const onDevice = (path?: string) => path?.toUpperCase().includes('/CORESIMULATOR/DEVICES/' + udid.toUpperCase() + '/')
  if (!text.trimStart().startsWith('{')) {
    if (/^Identifier:\s*(.+)$/m.exec(text)?.[1]?.trim() !== bundle || !onDevice(/^Path:\s*(.+)$/m.exec(text)?.[1])) return
    const thread = /(?:^|\n)Thread (\d+) Crashed[^\n]*\n((?:[ \t]*\d+[ \t]+[^\n]+(?:\n|$))+)/.exec(text)
    return { exception: /^Exception Type:\s*(.+)$/m.exec(text)?.[1]?.slice(0, 256), thread: thread?.[1], frames: thread?.[2]?.trim().split('\n').slice(0, 12).map(line => line.slice(0, 240)) }
  }
  const split = text.indexOf('\n')
  let info: Incident, metadata: { bundleID?: string } = {}
  try { info = JSON.parse(text) as Incident }
  catch {
    metadata = JSON.parse(text.slice(0, split))
    info = JSON.parse(text.slice(split + 1))
  }
  if ((info.bundleInfo?.CFBundleIdentifier ?? metadata.bundleID) !== bundle || !onDevice(info.procPath)) return
  const thread = info.faultingThread ?? info.threads?.findIndex(t => t.triggered)
  const frames = thread === undefined ? [] : info.threads?.[thread]?.frames ?? []
  return { exception: [info.exception?.type, info.exception?.signal, info.exception?.codes].filter(Boolean).join(' ').slice(0, 256),
    thread, frames: frames.slice(0, 12).map(f => String(f.symbol ?? f.imageOffset ?? '?').slice(0, 240)) }
}

export async function crashReports(bundle: string, requested: string | undefined, udid: string,
  folder = join(homedir(), 'Library/Logs/DiagnosticReports')) {
  checkBundle(bundle)
  if (requested !== undefined && !/^[a-f0-9]{64}$/.test(requested)) throw new Error('Choose a crash report id from this app.')
  const entries = await readdir(folder, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw new Error('The host could not list diagnostic reports.')
  })
  const results = []
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(ips|crash)$/i.test(entry.name)) continue
    const id = createHash('sha256').update(JSON.stringify([bundle, udid, entry.name])).digest('hex')
    if (requested && requested !== id) continue
    const file = await open(join(folder, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null)
    if (!file) continue
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024) continue
      const text = await file.readFile('utf8')
      const crash = summary(text, bundle, udid)
      if (!crash) continue
      if (requested) return text
      results.push({ id, date: stat.mtime.toISOString(), ...crash })
    } catch { /* A report may still be arriving or have a different format. */ }
    finally { await file.close() }
  }
  if (requested) throw new Error('No matching crash report for this app and simulator.')
  return results.sort((a,b) => b.date.localeCompare(a.date)).slice(0, 50)
}

export interface BuildQuery { scheme: string; destination?: string }
export async function buildApp(run: typeof runDevice, query: BuildQuery, udid: string, cwd: string, root: string) {
  if (typeof query.scheme !== 'string' || !/^[\w][\w .+-]{0,127}$/.test(query.scheme)) throw new Error('Give a scheme name.')
  const destination = 'platform=iOS Simulator,id=' + udid
  if (query.destination && query.destination.toUpperCase() !== destination.toUpperCase() && query.destination !== 'generic/platform=iOS Simulator')
    throw new Error('Choose the reserved simulator destination or generic/platform=iOS Simulator.')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(await realpath(root), 'build-'))
  const derived = join(directory, 'DerivedData')
  // Build phases execute project code. Restrict their writes even if a phase
  // ignores DerivedData or overrides a build setting. Never retry unsandboxed.
  const profile = `(version 1)(allow default)(deny network-outbound)(deny file-write*)
    (allow file-write* (subpath ${JSON.stringify(directory)}) (literal "/dev/null"))`
  const args = ['-p', profile, '/usr/bin/xcodebuild', '-scheme', query.scheme, '-destination', query.destination || destination,
    '-derivedDataPath', derived, '-disableAutomaticPackageResolution', '-skipPackageUpdates', '-quiet', 'build']
  const output = await run('/usr/bin/sandbox-exec', args, {
    what: 'Building simulator app', cwd, timeoutMs: 600000, buildDirectory: directory,
  })
  const diagnostics: string[] = []
  for (const line of (output.stdout + '\n' + output.stderr).split(/\r?\n/)) {
    const match = /^(?:(.+?):(\d+)(?::\d+)?:\s*|(?:xcodebuild|clang|ld):\s*)?((?:fatal )?error|warning):\s*(.+)$/.exec(line)
    if (match) diagnostics.push(`${match[1] ?? 'build'}:${match[2] ?? 0}: ${match[3]}: ${match[4]}`.slice(0, 1200))
    if (diagnostics.length >= 200) break
  }
  const failed = !!output.exitCode || output.stdout.includes('** BUILD FAILED **')
  let app: string | null = null
  if (!failed) {
    const products = join(derived, 'Build/Products')
    const paths: string[] = []
    for (const config of await readdir(products, { withFileTypes: true }).catch(() => [])) {
      if (!config.isDirectory() || !config.name.endsWith('-iphonesimulator')) continue
      const path = join(products, config.name)
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.endsWith('.app')) paths.push(join(path, entry.name))
      }
    }
    app = paths.find(p => p.endsWith('/' + query.scheme + '.app')) ?? (paths.length === 1 ? paths[0]! : null)
  }
  return { result: failed ? 'failed' : 'succeeded', diagnostics, app }
}
