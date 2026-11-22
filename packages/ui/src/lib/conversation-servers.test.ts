import { expect, it } from 'vitest'
import type { BackgroundTask } from '@harnessdesk/protocol'
import { conversationServers } from './conversation-servers'

const task = (extra: Partial<BackgroundTask> = {}): BackgroundTask => ({ id: 'owned', label: 'Serve app', kind: 'command', state: 'running', stoppable: true, command: 'pnpm dev', ...extra })
it('offers only running command tasks with a server command or a printed loopback URL', () => {
  expect(conversationServers([task(), task({ id: 'test', command: 'pnpm test' }), task({ id: 'done', state: 'completed' }), task({ id: 'agent', kind: 'agent' })]).map(one => one.task.id)).toEqual(['owned'])
  expect(conversationServers([task({ command: 'custom-server', output: 'Local: http://localhost:5733/\n' })])[0]?.urls).toEqual(['http://localhost:5733/'])
})
it('parses printed URLs, strips terminal escapes and rejects external hosts and credentials', () => {
  const output = '\x1b[32mhttp://127.0.0.2:5733/\x1b[0m http://[::1]:5734/path http://localhost:5733/ http://localhost:5733/ https://localhost.example.com/ http://localhost@evil.example/ http://user:pass@localhost:5733/'
  expect(conversationServers([task({ output })])[0]?.urls).toEqual(['http://127.0.0.2:5733/', 'http://[::1]:5734/path', 'http://localhost:5733/'])
})
