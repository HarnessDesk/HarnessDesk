import { expect, it } from 'vitest'
import { loopbackUrl } from './loopback-url'

it('recognizes HTTP loopback addresses after URL normalization', () => {
  for (const url of ['http://localhost:5733/', 'https://LOCALHOST/path', 'http://127.0.0.2/', 'http://127.1:5733/', 'http://[::1]/']) expect(loopbackUrl(url), url).toBe(new URL(url).href)
})

it('leaves other hosts, schemes and ambiguous addresses to ordinary navigation', () => {
  for (const url of ['https://example.com/', 'http://localhost.example.com/', 'http://127.0.0.1@example.com/', 'http://example.com@localhost/', 'http://[::ffff:127.0.0.1]/', 'http://192.168.1.1/', 'http://0.0.0.0/', 'file://localhost/a', 'javascript:alert(1)', '//localhost:5733/', 'localhost:5733', 'bad url']) expect(loopbackUrl(url), url).toBeNull()
})


it('restores only Markdown-encoded IPv6 host brackets', () => {
  expect(loopbackUrl('http://%5B::1%5D:5733/')).toBe('http://[::1]:5733/')
  expect(loopbackUrl('http://%5B::1%5D.example.com/')).toBeNull()
  expect(loopbackUrl('http://%5B::1%5D@example.com/')).toBeNull()
})
