// Installed as a fake ssh on the test's PATH.
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')
const { createConnection, createServer } = require('node:net')
const args = process.argv.slice(2)
const env = process.env
appendFileSync(env.HD_SSH_CALLS, JSON.stringify(args) + '\n')
const mode = readFileSync(env.HD_SSH_MODE, 'utf8')
if (args.includes('-L')) {
  const [path, host, port] = args[args.indexOf('-L') + 1].split(':')
  const server = createServer(client => {
    const peer = createConnection({ host, port: Number(port) })
    client.on('error', () => peer.destroy())
    peer.on('error', () => client.destroy())
    client.on('close', () => peer.destroy())
    peer.on('close', () => client.destroy())
    client.pipe(peer).pipe(client)
  })
  server.listen(path, () => writeFileSync(env.HD_SSH_TUNNEL, String(process.pid)))
} else if (mode === 'missing') process.exit(127)
else if (mode === 'stopped') { console.log('{"running":false}'); process.exit(3) }
else if (mode === 'key') { console.error('Host key verification failed.'); process.exit(255) }
else if (mode === 'auth') { console.error('Permission denied (publickey).'); process.exit(255) }
else if (mode === 'network') { console.error('Connection refused'); process.exit(255) }
else if (mode === 'bad-status') console.log('banner')
else console.log(readFileSync(env.HD_SSH_STATUS, 'utf8'))
