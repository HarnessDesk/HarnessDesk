import { expect, it } from 'vitest'
import type { BackgroundTask } from '@harnessdesk/protocol'
import { conversationServers, firstLocalUrl } from './conversation-servers'

const task = (extra: Partial<BackgroundTask> = {}): BackgroundTask => ({ id: 'owned', label: 'Serve app', kind: 'command', state: 'running', stoppable: true, command: 'pnpm dev', ...extra })
it('offers only running command tasks with a server command or a printed loopback URL', () => {
  expect(conversationServers([task(), task({ id: 'test', command: 'pnpm test' }), task({ id: 'done', state: 'completed' }), task({ id: 'agent', kind: 'agent' })]).map(one => one.task.id)).toEqual(['owned'])
  expect(conversationServers([task({ command: 'custom-server', output: 'Local: http://localhost:5733/\n' })])[0]?.urls).toEqual(['http://localhost:5733/'])
})
it('parses printed URLs, strips terminal escapes and rejects external hosts and credentials', () => {
  const output = '\x1b[32mhttp://127.0.0.2:5733/\x1b[0m http://[::1]:5734/path http://localhost:5733/ http://localhost:5733/ https://localhost.example.com/ http://localhost@evil.example/ http://user:pass@localhost:5733/'
  expect(conversationServers([task({ output })])[0]?.urls).toEqual(['http://127.0.0.2:5733/', 'http://[::1]:5734/path', 'http://localhost:5733/'])
})
it('reads the first loopback address a dev server printed, once it is printed whole', () => {
  // Vite bolds the port; the escape codes would otherwise cut it out of the address.
  expect(firstLocalUrl('  VITE v6  ready\n  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n')).toBe('http://localhost:5173/')
  expect(firstLocalUrl('Listening on localhost:3000\n')).toBe('http://localhost:3000/')
  expect(firstLocalUrl('ready on http://127.0.0.1:8080, press q\n')).toBe('http://127.0.0.1:8080/')
  // A port cut across two chunks is not an address yet, and nothing external ever is.
  expect(firstLocalUrl('Local: http://localhost:51')).toBeNull()
  expect(firstLocalUrl('see https://example.com:443/ and http://localhost@evil.example:80/\n')).toBeNull()
  // A loopback name inside someone else's address is not a loopback address.
  expect(firstLocalUrl('  Local: http://localhost:3000@evil.com\n')).toBeNull()
  expect(firstLocalUrl('  Local: https://evil.com/localhost:80\n')).toBeNull()
  expect(firstLocalUrl('open https://evil.com/?next=127.0.0.1:8080 now\n')).toBeNull()
  expect(firstLocalUrl('(http://[::1]:5734/)\n')).toBe('http://[::1]:5734/')
})
