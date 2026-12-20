// The fixture page: tries every way out, then speaks to its own plugin.
(async () => {
  const results = { heard: [] }
  const query = new URLSearchParams(location.search)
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
  }
  app.onDesk(state => { results.desk_online = state.online })
  window.results = results
  document.body.dataset.done = 'yes'
})().catch(error => { window.results = { error: String(error) }; document.body.dataset.done = 'yes' })
