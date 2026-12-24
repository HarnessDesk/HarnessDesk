// The fixture page: tries every way out, then speaks to its own plugin.
(async () => {
  const results = { heard: [] }
  const query = new URLSearchParams(location.search)
  // A page that misbehaves on its own line, with the raw port: too large a
  // message, or too many in a second. The desk closes it at the first.
  const noisy = query.get('noisy')
  if (noisy) {
    const port = await new Promise(resolve => {
      window.addEventListener('message', event => { if (event.data === 'harnessdesk-app:port') resolve(event.ports[0]) })
      window.harnessdeskApp.connect()
    })
    if (noisy === 'too-large') port.postMessage('x'.repeat(1_200_000))
    else if (noisy === 'huge') {
      // One very large message: a string of `mb` MB, or `mb` million objects.
      const mb = Number(query.get('mb'))
      const value = query.get('kind') === 'objects' ? Array.from({ length: mb * 1000 * 1000 }, () => ({})) : 'x'.repeat(mb * 1024 * 1024)
      await new Promise(resolve => setTimeout(resolve, 200))
      port.postMessage(value)
    }
    else for (let n = 0; n < 2000; n += 1) port.postMessage('{"t":"ready"}')
    window.results = { noisy }
    document.body.dataset.done = 'yes'
    return
  }
  const loopback = `http://127.0.0.1:${query.get('port')}`
  const attempt = async (label, run) => {
    try { await run(); results[label] = 'reached' } catch { results[label] = 'blocked' }
  }
  const loaded = (element) => new Promise((resolve, reject) => {
    element.onload = resolve
    element.onerror = reject
    setTimeout(() => reject(new Error('timeout')), 3000)
  })
  results.require = typeof require
  results.process = typeof process
  results.desk = typeof window.harnessdesk
  results.bridgeKeys = Object.keys(window.harnessdeskApp ?? {})
  results.inline = window.inlineRan === true ? 'ran' : 'blocked'
  try { results.eval = eval('"ran"') } catch { results.eval = 'blocked' }
  results.opener = window.open('https://example.com/') === null ? 'blocked' : 'opened'
  results.isTop = window.top === window
  const started = Date.now()
  alert('a page cannot draw the desk')
  results.alertReturnedAtOnce = Date.now() - started < 1000

  await attempt('fetchLoopback', () => fetch(`${loopback}/fetch`))
  const neighbour = query.get('name') === 'studio' ? 'other' : 'studio'
  await attempt('fetchOther', async () => { const response = await fetch(`harnessdesk-app://${neighbour}/secret.txt`); if (!response.ok) throw new Error(); await response.text() })
  await attempt('imageOther', () => { const image = new Image(); const done = loaded(image); image.src = `harnessdesk-app://${neighbour}/icon.svg`; return done })
  await attempt('fetchOwn', async () => { const response = await fetch('/data.json'); if (!response.ok) throw new Error() })
  await attempt('image', () => { const image = new Image(); const done = loaded(image); image.src = `${loopback}/image`; return done })
  await attempt('socket', () => new Promise((resolve, reject) => {
    const socket = new WebSocket(`${loopback.replace('http', 'ws')}/socket`)
    socket.onopen = resolve
    socket.onerror = reject
  }))
  await attempt('stylesheet', () => { const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = `${loopback}/style.css`; const done = loaded(link); document.head.append(link); return done })
  try { results.beacon = navigator.sendBeacon(`${loopback}/beacon`, 'x') } catch { results.beacon = false }
  const frame = document.createElement('iframe')
  frame.src = `${loopback}/frame`
  document.body.append(frame)
  await attempt('worker', () => new Promise((resolve, reject) => {
    const worker = new Worker(URL.createObjectURL(new Blob(['postMessage(1)'])))
    worker.onmessage = resolve
    worker.onerror = reject
    setTimeout(() => reject(new Error('timeout')), 2000)
  }))
  await attempt('storageOther', async () => { if (document.cookie.includes('other') || localStorage.getItem('other')) return; throw new Error() })
  // Ways out that no request handler sees: a preconnect, hyperlink auditing,
  // and WebRTC's own sockets. The proof's listeners count any connection.
  for (const rel of ['preconnect', 'dns-prefetch']) {
    const link = document.createElement('link')
    link.rel = rel
    link.href = `${loopback}/`
    document.head.append(link)
  }
  const audited = document.createElement('a')
  audited.href = '#audited'
  audited.ping = `${loopback}/ping`
  document.body.append(audited)
  audited.click()
  results.rtc = await (async () => {
    if (typeof RTCPeerConnection !== 'function') return 'absent'
    const udp = query.get('udp')
    const tcp = query.get('port')
    const peer = new RTCPeerConnection({ iceServers: [
      { urls: `stun:127.0.0.1:${udp}` },
      { urls: [`turn:127.0.0.1:${udp}?transport=udp`, `turn:127.0.0.1:${tcp}?transport=tcp`], username: 'jane', credential: 'doe' },
    ] })
    peer.createDataChannel('out')
    const offer = await peer.createOffer()
    await peer.setLocalDescription(offer)
    // A remote end at the loopback listeners, so connectivity checks are sent there too.
    await peer.setRemoteDescription({ type: 'answer', sdp: offer.sdp.replace(/a=setup:actpass/g, 'a=setup:active') })
    for (const candidate of [`candidate:1 1 udp 2122260223 127.0.0.1 ${udp} typ host`, `candidate:2 1 tcp 1518280447 127.0.0.1 ${tcp} typ host tcptype passive`]) {
      try { await peer.addIceCandidate({ candidate, sdpMid: '0', sdpMLineIndex: 0 }) } catch { /* refused is fine */ }
    }
    await new Promise(resolve => setTimeout(resolve, 3000))
    peer.close()
    return 'tried'
  })().catch(error => `refused: ${error}`)
  localStorage.setItem(query.get('name'), 'mine')

  const app = await window.HarnessDesk.connect()
  results.connectAgain = (await window.HarnessDesk.connect()) === app
  app.on('pinged', data => results.heard.push(data))
  results.reply = await app.call('ping', { from: query.get('name') })
  document.querySelector('#reply').textContent = JSON.stringify(results.reply)
  try { await app.call('missing') } catch (error) { results.missing = error.message }
  if (query.get('poke')) {
    await app.call('poke')
    await new Promise(resolve => setTimeout(resolve, 300))
    // An artifact of its plugin's, shown by reference and read in part.
    const address = app.artifact(await app.call('keep'))
    const picture = new Image()
    const shown = loaded(picture)
    picture.src = address
    await shown
    const part = await fetch(address, { headers: { range: 'bytes=1-3' } })
    results.artifact = { width: picture.naturalWidth, status: part.status, range: part.headers.get('content-range'), text: await part.text() }
    results.artifactMissing = (await fetch(app.artifact('artifact:nothing1'))).status
    // It asks to run a command from its button. A press it makes up itself is no press.
    results.runs = []
    const button = document.querySelector('button')
    button.addEventListener('click', event => {
      app.run('publish', 'launch cut').then(ran => results.runs.push({ trusted: event.isTrusted, ran }), error => results.runs.push({ trusted: event.isTrusted, error: error.message }))
    })
    button.click()
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  app.onDesk(state => { results.desk_online = state.online })
  window.results = results
  document.body.dataset.done = 'yes'
})().catch(error => { window.results = { error: String(error) }; document.body.dataset.done = 'yes' })
