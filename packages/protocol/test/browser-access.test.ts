import assert from 'node:assert/strict'
import { test } from 'node:test'

import { browserAddressRefusal, browserSiteFromInput, browserSiteOf, isLocalHost } from '../src/browser-access.js'
import { clientTierFor, parseClientMessage, ValidationError } from '../src/index.js'

/**
 * A site, as the browser's per-site access keys it: the host and any port,
 * one site for http and https, a name in another script in the ASCII form a
 * lookalike cannot pass for, files on this computer as one site that is not
 * local, pages that reach no site at all, and the addresses the browser tools
 * open at all.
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

test('local hosts are local, files are not; every port of localhost is its own site', () => {
  for (const address of ['http://localhost:5173/', 'http://127.0.0.1:3000', 'http://[::1]:8080/', 'http://shop.localhost/', 'https://acme.test/']) {
    assert.equal(browserSiteOf(address)?.local, true, address)
  }
  assert.equal(browserSiteOf('http://localhost:5173/')?.key, 'localhost:5173')
  assert.notEqual(browserSiteOf('http://localhost:5173/')?.key, browserSiteOf('http://localhost:3000/')?.key)
  assert.equal(browserSiteOf('https://localhost.example.com/')?.local, false)
  assert.equal(browserSiteOf('https://test.example.com/')?.local, false)
  // Files on this computer are one site, asked about once: the local default is for local servers.
  assert.deepEqual(browserSiteOf('file:///tmp/report.html'), { key: 'file:', label: 'Files on this computer', local: false })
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
  assert.equal(browserSiteOf('blob:null/7f0c'), null)
  // The browser's own pages are no site anyone answers for.
  assert.equal(browserSiteOf('chrome-extension://abc/page.html'), null)
  assert.equal(browserSiteOf('view-source:https://example.com/'), null)
})

test('the browser tools open pages only, decided on the parsed scheme', () => {
  for (const address of ['https://example.com/', 'http://localhost:5173/', 'file:///tmp/a.html', 'about:blank', 'about:srcdoc', 'data:text/html,hi', 'blob:https://example.com/7f0c', ' HTTPS://example.com/ ']) {
    assert.equal(browserAddressRefusal(address), null, address)
  }
  const refused: ReadonlyArray<readonly [string, RegExp]> = [
    ['view-source:https://example.com/', /view-source:/],
    ['javascript:alert(1)', /javascript: address runs code/],
    ['\x01javascript:alert(1)', /javascript: address runs code/],
    ['  JaVaScRiPt:alert(1)', /javascript: address runs code/],
    ['java\nscript:alert(1)', /javascript: address runs code/],
    ['chrome://settings', /chrome: address is one of the browser's own pages/],
    ['chrome-extension://abc/page.html', /chrome-extension: address/],
    ['devtools://devtools/bundled/inspector.html', /devtools: address/],
    ['about:version', /about: page is one of the browser's own/],
    ['ftp://example.com/a', /ftp: addresses/],
    ['mailto:jane@example.com', /mailto: addresses/],
    ['example.com', /not an address the browser can open/],
  ]
  for (const [address, words] of refused) {
    const sentence = browserAddressRefusal(address)
    assert.ok(sentence && words.test(sentence), `${JSON.stringify(address)} → ${sentence}`)
    assert.match(sentence!, /\.$/, 'a sentence the agent can read')
  }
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
  assert.doesNotThrow(() => parse({ dismissReset: true }))
  assert.throws(() => parse({ dismissReset: false }), ValidationError)
  assert.throws(() => parse({}), ValidationError)
  assert.throws(() => parse({ allowLocal: 'yes' }), ValidationError)
  assert.throws(() => parse({ allowLocal: true, remove: { site: 'example.com', kind: 'site' } }), ValidationError)
  assert.throws(() => parse({ add: { site: 'example.com', kind: 'everything', decision: 'allow' } }), ValidationError)
  assert.throws(() => parse({ add: { site: 'example.com', kind: 'site', decision: 'maybe' } }), ValidationError)
  assert.throws(() => parse({ add: { site: '', kind: 'site', decision: 'allow' } }), ValidationError)
  assert.throws(() => parse({ add: { site: 'x'.repeat(301), kind: 'site', decision: 'allow' } }), ValidationError)
  assert.doesNotThrow(() => parseClientMessage({ id: 2, method: 'app/browserSites/get', params: {} }))
})

test('saved sign-ins accept only the intended fields on each wire method', () => {
  const parse = (action: string, params: unknown) => parseClientMessage({ id: 1, method: 'app/signIns/' + action, params })
  const add = { site: 'staging.acme.dev', username: 'jane@acme.dev', password: 'fake password' }
  for (const [action, params] of Object.entries({ list: {}, add, replace: { id: '1', password: 'fake' }, remove: { id: '1' } })) {
    assert.equal(clientTierFor('app/signIns/' + action), null)
    assert.doesNotThrow(() => parse(action, params))
    assert.throws(() => parse(action, { ...params, extra: true }), ValidationError)
  }
  assert.doesNotThrow(() => parse('add', { ...add, seed: 'JBSWY3DPEHPK3PXP' }))
  for (const bad of [{ ...add, password: '' }, { ...add, username: ' ' }, { ...add, seed: 1 }, { ...add, site: 'file:///tmp' }, { ...add, site: 'http://staging.acme.dev' }]) {
    assert.throws(() => parse('add', bad), ValidationError)
  }
  assert.throws(() => parse('remove', { id: '' }), ValidationError)
  assert.throws(() => parse('replace', { id: '1' }), ValidationError)
})
