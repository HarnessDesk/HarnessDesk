import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
const launcher = '"$HOME/.local/bin/harnessdesk-host"'
const tokenFormat = /^[a-f0-9]{64}$/
const notConnected = detail => ({ state: 'not-connected', detail })

export const parseSshDestination = value => {
  const fail = () => { throw new Error('Enter an SSH destination like work-box or jane@work-box:2222.') }
  if (typeof value !== 'string' || value.length > 320 || /[^!-~]/.test(value)) return fail()
  const match = /^(?:([a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63})@)?(\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,252})(?::([0-9]{1,5}))?$/.exec(value)
  if (!match) return fail()
  const [, user, host, rawPort] = match
  const address = host.startsWith('[') ? host.slice(1, -1) : host
  if (host.startsWith('[') && isIP(address) !== 6) return fail()
  const port = rawPort === undefined ? null : Number(rawPort)
  if (port !== null && (port < 1 || port > 65535)) return fail()
  return { target: user ? `${user}@${address}` : address, port }
}

const sshArgs = ({ target, port }, extra) => [
  '-o', 'BatchMode=yes', '-o', 'NumberOfPasswordPrompts=0', '-o', 'StrictHostKeyChecking=yes',
  '-o', 'ConnectTimeout=6', '-o', 'ControlPath=none', '-o', 'PermitLocalCommand=no',
  '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'RemoteCommand=none',
  ...(port === null ? [] : ['-p', String(port)]), ...extra, '--', target,
]
const sshEnv = options => ({ ...(options.env ?? process.env), LC_ALL: 'C', SSH_ASKPASS_REQUIRE: 'never' })
const terminalHelp = ({ target, port }) => `ssh ${port === null ? '' : `-p ${port} `}-- ${target}`
const fromSshError = (error, address) => {
  if (error.code === 'ENOENT') return notConnected('SSH is unavailable on this Mac.')
  if (error.code === 127) return { state: 'not-installed',
    detail: 'Extract the matching host archive on that machine, then run the install command there.',
    command: 'sh ./harnessdesk-host/install.sh' }
  if (error.code === 69) return notConnected('Check that the host archive matches that machine. It needs Node.js 22.19 or later; after installing Node, run install.sh there again.')
  if (error.code === 3) return { state: 'not-running', detail: 'Start the host on that machine to open its window.' }
  if (/host key|permission denied|authentication failed/i.test(String(error.stderr ?? ''))) {
    return { ...notConnected('Connect once in Terminal, then try again.'), command: terminalHelp(address) }
  }
  return notConnected('Could not reach the machine over SSH.')
}

export const checkMachine = async (destination, options, signal) => {
  const address = parseSshDestination(destination)
  let output
  try {
    const { stdout } = await run(options.binary ?? 'ssh', [...sshArgs(address, ['-nT', '-o', 'ClearAllForwardings=yes']),
      `test -x ${launcher} || exit 127; exec ${launcher} status`],
    { env: sshEnv(options), timeout: 10_000, maxBuffer: 16_384, signal })
    output = JSON.parse(stdout)
  } catch (error) {
    if (error instanceof SyntaxError) return notConnected('The machine returned an unreadable host status.')
    return fromSshError(error, address)
  }
  if (typeof output?.version !== 'string' || !/^\d+\.\d+\.\d+[-+.\w]*$/.test(output.version) ||
      !Number.isSafeInteger(output.protocolVersion) || !Number.isInteger(output.port) ||
      output.port < 1 || output.port > 65_535 || typeof output.token !== 'string' || !tokenFormat.test(output.token)) {
    return notConnected('The machine returned an unreadable host status.')
  }
  if (output.version !== options.version || output.protocolVersion !== options.protocolVersion) {
    const versions = output.version === options.version
      ? `This app uses protocol ${options.protocolVersion}. The host uses protocol ${output.protocolVersion}.`
      : `This app is ${options.version}. The host is ${output.version}.`
    return { state: 'different-version', detail: `${versions} Install a matching release.` }
  }
  return { state: 'ready', port: output.port, token: output.token }
}

export const startMachine = async (destination, options, signal) => {
  const address = parseSshDestination(destination)
  try {
    await run(options.binary ?? 'ssh', [...sshArgs(address, ['-nT', '-o', 'ClearAllForwardings=yes']),
      `test -x ${launcher} || exit 127; exec ${launcher} start`],
    { env: sshEnv(options), timeout: 45_000, maxBuffer: 16_384, signal })
  } catch (error) {
    // Another launch can win the race. Check for its answer before reporting failure.
    const checked = await checkMachine(destination, options, signal)
    if (checked.state !== 'not-running') return checked
    return error.code === 127 || error.code === 255 ? fromSshError(error, address)
      : { state: 'not-running', detail: 'The host did not start. Run the start command in Terminal to see why.',
        command: 'harnessdesk-host start' }
  }
  return checkMachine(destination, options, signal)
}

/** Each connection uses a private Unix forward and one stable local HTTP origin. */
const serveTunnel = async upstream => {
  let origin
  const peers = new Set()
  const headerMatches = (req, upgrade) => {
    const [host, ...extraHosts] = req.headersDistinct.host ?? []
    const [from, ...extraOrigins] = req.headersDistinct.origin ?? []
    return host === new URL(origin).host && extraHosts.length === 0 && extraOrigins.length === 0 &&
      (from === origin || (!upgrade && from === undefined))
  }
  const forward = (req, tunnel, upgrade, receive) => {
    const headers = { ...req.headers, host: `127.0.0.1:${tunnel.port}` }
    if (headers.origin) headers.origin = `http://${headers.host}`
    delete headers.referer
    if (!upgrade) headers.connection = 'close'
    const outgoing = request({ socketPath: tunnel.path, method: req.method, path: req.url, headers, agent: false }, receive)
    return outgoing
  }
  const server = createServer((req, res) => {
    if (!headerMatches(req, false)) { res.writeHead(403).end('Forbidden'); return }
    const tunnel = upstream()
    if (!tunnel) { res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }).end('Reconnecting…'); return }
    const outgoing = forward(req, tunnel, false, remote => {
      res.writeHead(remote.statusCode ?? 502, { ...remote.headers, 'referrer-policy': 'no-referrer' })
      remote.on('error', () => res.destroy())
      remote.pipe(res)
    })
    outgoing.on('error', () => {
      if (res.headersSent) res.destroy()
      else res.writeHead(503).end('Reconnecting…')
    })
    res.on('close', () => outgoing.destroy())
    req.pipe(outgoing)
  })
  server.on('connection', socket => {
    peers.add(socket)
    socket.once('close', () => peers.delete(socket))
  })
  server.on('upgrade', (req, socket, head) => {
    const tunnel = upstream()
    if (!tunnel || !headerMatches(req, true) || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.destroy()
      return
    }
    const outgoing = forward(req, tunnel, true, remote => {
      socket.end(`HTTP/1.1 ${remote.statusCode ?? 502} Upgrade refused\r\nContent-Length: 0\r\n\r\n`)
      remote.resume()
    })
    outgoing.on('error', () => socket.destroy())
    socket.on('error', () => outgoing.destroy())
    socket.once('close', () => outgoing.destroy())
    outgoing.once('upgrade', (remote, stream, initial) => {
      const headers = remote.headers
      const response = [
        'HTTP/1.1 101 Switching Protocols', 'Connection: Upgrade', 'Upgrade: websocket',
        ...['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions']
          .filter(name => typeof headers[name] === 'string').map(name => `${name}: ${headers[name]}`),
      ]
      stream.on('error', () => socket.destroy())
      stream.once('close', () => socket.destroy())
      socket.once('close', () => stream.destroy())
      socket.write(response.join('\r\n') + '\r\n\r\n')
      if (initial.length) socket.write(initial)
      if (head.length) stream.write(head)
      socket.pipe(stream).pipe(socket)
    })
    outgoing.end()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${server.address().port}`
  return { origin, close: () => new Promise(resolve => {
    for (const socket of peers) socket.destroy()
    server.close(resolve)
  }) }
}

const probe = (tunnel, signal) => new Promise(resolve => {
  const req = request({ socketPath: tunnel.path, method: 'HEAD', path: `/?token=${tunnel.token}`,
    headers: { host: `127.0.0.1:${tunnel.port}` }, timeout: 1500, signal, agent: false }, res => {
    res.resume()
    resolve(res.statusCode === 200)
  })
  req.on('timeout', () => req.destroy())
  req.on('error', () => resolve(false))
  req.end()
})

export const connectMachine = async (destination, options, changed, initial) => {
  const address = parseSshDestination(destination)
  const controller = new AbortController()
  const { signal } = controller
  const directory = await mkdtemp(join(tmpdir(), 'hd-ssh-'))
  let current = null
  let listener
  try { listener = await serveTunnel(() => current) }
  catch (error) { await rm(directory, { recursive: true, force: true }); throw error }
  const firstDelay = options.retryMs ?? 500

  const loop = async () => {
    let delay = firstDelay
    let status = initial
    let attempt = 0
    while (!signal.aborted) {
      status ??= await checkMachine(destination, options, signal)
      if (signal.aborted) break
      if (status.state === 'ready') {
        const tunnel = { path: join(directory, String(++attempt)), token: status.token, port: status.port }
        // OpenSSH's stream-local listener lives in a directory private to this connection.
        const args = sshArgs(address, ['-nNT', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=5',
          '-o', 'ServerAliveCountMax=2', '-L', `${tunnel.path}:127.0.0.1:${tunnel.port}`])
        const child = spawn(options.binary ?? 'ssh', args, { env: sshEnv(options), stdio: 'ignore', signal })
        let running = true
        const done = new Promise(resolve => {
          child.on('error', () => { running = false })
          child.once('close', () => { running = false; resolve() })
        })
        try {
          const until = Date.now() + 10_000
          while (running && !signal.aborted && Date.now() < until) {
            if (await probe(tunnel, signal)) {
              current = tunnel
              delay = firstDelay
              changed({ state: 'connected', url: `${listener.origin}/?token=${tunnel.token}` })
              // SSH can stay alive when the host process behind it restarts.
              while (running && !signal.aborted) {
                await Promise.race([done, wait(4000, undefined, { signal })])
                if (!running || !await probe(tunnel, signal)) break
              }
              break
            }
            await Promise.race([done, wait(100, undefined, { signal })])
          }
        } finally {
          current = null
          if (running) child.kill()
          await done
          await rm(tunnel.path, { force: true })
        }
      }
      if (signal.aborted) break
      changed({ state: 'reconnecting', ...(status.state === 'ready' ? {} : { problem: status }) })
      status = null
      await wait(delay, undefined, { signal })
      delay = Math.min(delay * 2, 15_000)
    }
  }
  const work = loop().catch(() => {
    if (!signal.aborted) changed({ state: 'reconnecting', problem: notConnected('The SSH tunnel could not be opened.') })
  })
  let closed
  return { origin: listener.origin, close: () => closed ??= (async () => {
    controller.abort()
    await Promise.all([listener.close(), work])
    await rm(directory, { recursive: true, force: true })
  })() }
}
