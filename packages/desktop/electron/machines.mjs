import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkMachine, connectMachine, parseSshDestination, startMachine } from './machines-ssh.mjs'

const normalizeDestination = destination => {
  const { target, port } = parseSshDestination(destination)
  return JSON.stringify([target, port])
}
const nameOf = value => {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 80 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Enter a machine name of up to 80 characters.')
  }
  return value.trim()
}
const visible = result => result.state === 'ready' ? { state: 'ready' } : result
const disconnected = { state: 'not-connected' }

export const createMachines = ({ directory, sshOptions, windowFor, changed }) => {
  const file = join(directory, 'machines.json')
  const status = new Map()
  const connections = new Map()
  const checks = new Map()
  const lifetime = new AbortController()
  let records
  let writes = Promise.resolve()
  let dropped = Promise.resolve()
  let closing
  const load = () => records ??= readFile(file, 'utf8').then(text => {
    const value = JSON.parse(text)
    if (!Array.isArray(value)) throw new Error('The saved machine list could not be read.')
    return value.map(row => {
      if (typeof row.id !== 'string') throw new Error('The saved machine list could not be read.')
      normalizeDestination(row.destination)
      return { id: row.id, name: nameOf(row.name), destination: row.destination }
    })
  }, error => {
    if (error.code === 'ENOENT') return []
    throw new Error('The saved machine list could not be read.')
  })
  const list = async () => (await load()).map(row => ({ ...row, ...(status.get(row.id) ?? disconnected) }))
  const notify = () => void list().then(changed).catch(() => {})
  const save = async rows => {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, JSON.stringify(rows, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } finally { await rm(temp, { force: true }) }
    records = Promise.resolve(rows)
    return list()
  }
  const queue = operation => {
    const work = writes.then(operation)
    writes = work.catch(() => {})
    return work
  }

  const disconnect = entry => {
    entry.controller.abort()
    entry.window?.close()
    const finished = entry.connection?.then(connection => connection?.close()).catch(() => {})
    if (finished) dropped = Promise.all([dropped, finished]).then(() => {})
  }

  const open = async (id, start) => {
    const row = (await load()).find(machine => machine.id === id)
    if (!row || lifetime.signal.aborted) return list()
    const existing = connections.get(id)
    if (existing) {
      existing.window?.focus()
      return list()
    }
    const controller = new AbortController()
    const entry = { controller, connection: null, window: null }
    connections.set(id, entry)
    const closeEntry = () => {
      if (connections.get(id) !== entry) return
      connections.delete(id)
      status.delete(id)
      disconnect(entry)
      notify()
    }
    const connect = async () => {
      const found = start ? await startMachine(row.destination, sshOptions, controller.signal)
        : await checkMachine(row.destination, sshOptions, controller.signal)
      if (controller.signal.aborted) return null
      if (found.state !== 'ready') {
        connections.delete(id)
        status.set(id, visible(found))
        notify()
        return null
      }
      let latest, met = false
      const connection = await connectMachine(row.destination, sshOptions, event => {
        if (controller.signal.aborted) return
        latest = event
        if (event.state === 'connected') met = true
        entry.window?.update(event)
        // Unreachable is the ordinary reason to still be retrying, so the row keeps saying so.
        status.set(id, event.state === 'connected' ? { state: 'connected' }
          : event.problem && event.problem.state !== 'not-connected' ? event.problem
          : { ...event.problem, state: met ? 'reconnecting' : 'connecting' })
        notify()
      }, found)
      if (controller.signal.aborted) { await connection.close(); return null }
      try {
        entry.window = windowFor({ name: row.name, origin: connection.origin, onClose: closeEntry })
        if (latest) entry.window.update(latest)
        else status.set(id, { state: 'connecting' })
        notify()
        return connection
      } catch (error) {
        await connection.close()
        throw error
      }
    }
    entry.connection = connect()
    try { await entry.connection }
    catch {
      if (!controller.signal.aborted) {
        connections.delete(id)
        status.set(id, { ...disconnected, detail: 'The SSH tunnel could not be opened.' })
        notify()
      }
    }
    return list()
  }

  const invoke = async (operation, value, destination) => {
    if (lifetime.signal.aborted) throw new Error('The app is closing.')
    switch (operation) {
      case 'list': return list()
      case 'check': {
        const key = normalizeDestination(value)
        const checked = visible(await checkMachine(value, sshOptions, lifetime.signal))
        if (checks.size >= 32) checks.delete(checks.keys().next().value)
        checks.set(key, checked)
        return checked
      }
      case 'add': return queue(async () => {
        const name = nameOf(value)
        const key = normalizeDestination(destination)
        const checked = checks.get(key)
        if (!checked) throw new Error('Check the connection before saving this machine.')
        const rows = await load()
        if (rows.length >= 50) throw new Error('Remove a saved machine before adding another one.')
        if (rows.some(row => normalizeDestination(row.destination) === key)) throw new Error('This SSH destination is already saved.')
        const id = randomUUID()
        const saved = await save([...rows, { id, name, destination }])
        status.set(id, checked)
        checks.delete(key)
        notify()
        return saved.map(row => row.id === id ? { ...row, ...checked } : row)
      })
      case 'open': return open(value, false)
      case 'start': return open(value, true)
      case 'remove': return queue(async () => {
        const rows = await load()
        await save(rows.filter(row => row.id !== value))
        const entry = connections.get(value)
        connections.delete(value)
        if (entry) disconnect(entry)
        status.delete(value)
        notify()
        return list()
      })
      default: throw new Error('Unknown machine action.')
    }
  }
  return {
    invoke,
    close: () => closing ??= (async () => {
      lifetime.abort()
      const entries = [...connections.values()]
      connections.clear()
      for (const entry of entries) disconnect(entry)
      await Promise.all([dropped, writes])
    })(),
  }
}
