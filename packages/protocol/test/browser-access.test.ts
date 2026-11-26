import assert from 'node:assert/strict'
import { test } from 'node:test'

import { browserSiteFromInput, browserSiteOf, isLocalHost } from '../src/browser-access.js'
import { parseClientMessage, ValidationError } from '../src/index.js'

/**
 * A site, as the browser's per-site access keys it: the host and any port,
 * one site for http and https, a name in another script in the ASCII form a
 * lookalike cannot pass for, files on this computer as one site, and pages
 * that reach no site at all.
 */

test('a site is its host and port, the same for http and https', () => {
  assert.deepEqual(browserSiteOf('https://example.com/a?b=c#d'), { key: 'example.com', label: 'example.com', local: false })
  assert.deepEqual(browserSiteOf('http://example.com/'), { key: 'example.com', label: 'example.com', local: false })
  assert.equal(browserSiteOf('https://EXAMPLE.com./path')?.key, 'example.com')
  assert.equal(browserSiteOf('https://example.com:8443/')?.key, 'example.com:8443')
  // A default port is no port: the URL says so, and so does the key.
  assert.equal(browserSiteOf('https://example.com:443/')?.key, 'example.com')
  assert.notEqual(browserSiteOf('https://app.example.com/')?.key, browserSiteOf('https://example.com/')?.key)
})

test('local hosts and files are local; every port of localhost is its own site', () => {
  for (const address of ['http://localhost:5173/', 'http://127.0.0.1:3000', 'http://[::1]:8080/', 'http://shop.localhost/', 'https://acme.test/']) {
    assert.equal(browserSiteOf(address)?.local, true, address)
  }
  assert.equal(browserSiteOf('http://localhost:5173/')?.key, 'localhost:5173')
  assert.notEqual(browserSiteOf('http://localhost:5173/')?.key, browserSiteOf('http://localhost:3000/')?.key)
  assert.equal(browserSiteOf('https://localhost.example.com/')?.local, false)
  assert.equal(browserSiteOf('https://test.example.com/')?.local, false)
  assert.deepEqual(browserSiteOf('file:///tmp/report.html'), { key: 'file:', label: 'Files on this computer', local: true })
  assert.equal(isLocalHost('LOCALHOST.'), true)
  assert.equal(isLocalHost('example.com'), false)
})

test('a name in another script is keyed and shown in its ASCII form', () => {
  const site = browserSiteOf('https://bücher.example/')
  assert.equal(site?.key, 'xn--bcher-kva.example')
  assert.equal(site?.label, 'xn--bcher-kva.example')
  // A Cyrillic lookalike of a Latin name is a different site, and reads as one.
  assert.notEqual(browserSiteOf('https://аpple.com/')?.key, 'apple.com')
})

test('about: and data: pages reach no site; a blob belongs to the site that made it', () => {
  assert.equal(browserSiteOf('about:blank'), null)
  assert.equal(browserSiteOf('data:text/html,<p>hi</p>'), null)
  assert.equal(browserSiteOf('not a url'), null)
  assert.equal(browserSiteOf('blob:https://example.com/7f0c')?.key, 'example.com')
  assert.equal(browserSiteOf('chrome-extension://abc/page.html')?.local, false)
})

test('a site typed into Settings is read the way an address bar reads it', () => {
  assert.equal(browserSiteFromInput('example.com')?.key, 'example.com')
  assert.equal(browserSiteFromInput('  example.com/login ')?.key, 'example.com')
  assert.equal(browserSiteFromInput('localhost:5173')?.key, 'localhost:5173')
  assert.equal(browserSiteFromInput('http://acme.dev:8080/x')?.key, 'acme.dev:8080')
  assert.equal(browserSiteFromInput(''), null)
  assert.equal(browserSiteFromInput('   '), null)
})

test('the Sites wire takes exactly one change, and refuses anything else', () => {
  const parse = (params: unknown) => parseClientMessage({ id: 1, method: 'app/browserSites/set', params })
  assert.doesNotThrow(() => parse({ allowLocal: false }))
  assert.doesNotThrow(() => parse({ add: { site: 'example.com', kind: 'site', decision: 'block' } }))
  assert.doesNotThrow(() => parse({ remove: { site: 'example.com', kind: 'download' } }))
  assert.throws(() => parse({}), ValidationError)
  assert.throws(() => parse({ allowLocal: 'yes' }), ValidationError)
  assert.throws(() => parse({ allowLocal: true, remove: { site: 'example.com', kind: 'site' } }), ValidationError)
  assert.throws(() => parse({ add: { site: 'example.com', kind: 'everything', decision: 'allow' } }), ValidationError)
  assert.throws(() => parse({ add: { site: 'example.com', kind: 'site', decision: 'maybe' } }), ValidationError)
  assert.throws(() => parse({ add: { site: '', kind: 'site', decision: 'allow' } }), ValidationError)
  assert.throws(() => parse({ add: { site: 'x'.repeat(301), kind: 'site', decision: 'allow' } }), ValidationError)
  assert.doesNotThrow(() => parseClientMessage({ id: 2, method: 'app/browserSites/get', params: {} }))
})
