import { createServer } from 'node:http'
import { fromB64u, idFromPub } from '@harnessdesk/crypto'
import { RelaySim } from '@harnessdesk/phone-link/relay-sim'

/** The account service and its relay in miniature, on this machine's loopback: one desk, one placeholder person. */
export const fakeAccountService = async () => {
  const s = { approved: false, signedOut: false, relay: null as RelaySim | null, calls: [] as string[], url: '', close: async () => {} }
  let deskId = ''
  let name = ''
  const answer = async (path: string, body: Record<string, string>): Promise<unknown> => {
    switch (path) {
      case '/v1/desk/challenge': return { challenge: 'A'.repeat(43), expiresAt: Math.floor(Date.now() / 1000) + 600 }
      case '/v1/desk-link/start': {
        deskId = await idFromPub(fromB64u(body.deskPub!))
        name = body.name!
        s.relay ??= await RelaySim.start(deskId)
        s.relay.tokens.add('fake-relay-session')
        return { userCode: 'ABCD-EFGH', pollSecret: 'p'.repeat(43), verifyUrl: `${s.url}/link#code=ABCD-EFGH`, expiresAt: Math.floor(Date.now() / 1000) + 600, intervalSeconds: 1 }
      }
      case '/v1/desk-link/poll': return s.approved ? { status: 'approved', deskId } : { status: 'pending' }
      case '/v1/desk/session': return { deskToken: 'fake-desk-session', expiresAt: Math.floor(Date.now() / 1000) + 3600, relayUrl: s.relay!.url, relayToken: 'fake-relay-session' }
      case '/v1/desk/account': return { account: { name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }, desk: { deskId, name }, phones: [] }
      case '/v1/invites': return { inviteId: 'invite-id', token: 'i'.repeat(43), expiresAt: Math.floor(Date.now() / 1000) + 600 }
      case '/v1/desks/revoke': s.signedOut = true; return { ok: true }
      default: return null
    }
  }
  const server = createServer((request, response) => {
    const parts: Buffer[] = []
    request.on('data', (part: Buffer) => parts.push(part))
    request.on('end', () => {
      const path = new URL(request.url ?? '/', 'http://fake').pathname
      s.calls.push(path)
      void answer(path, JSON.parse(Buffer.concat(parts).toString() || '{}') as Record<string, string>).then(reply => {
        response.writeHead(reply ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(reply ?? { error: { code: 'not_found' } }))
      })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (typeof address !== 'object' || address === null) throw new Error('no port')
  s.url = `http://127.0.0.1:${address.port}`
  s.close = async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await s.relay?.close() }
  return s
}
