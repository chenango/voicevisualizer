// "Send to BrushPrint" bookmark. Runs on the painter's own Pinterest board page, in their own
// browser: scrolls the board, collects every pin it shows, then hands the list to BrushPrint
// through window.postMessage. Nothing is sent anywhere else.

function collector(APP: string) {
  const w = window as any
  if (w.__bpRunning) return
  if (!/(^|\.)pinterest\.[a-z.]+$/i.test(location.hostname)) {
    alert('Open one of your Pinterest boards first, then click Send to BrushPrint.')
    return
  }
  w.__bpRunning = true

  const box = document.createElement('div')
  box.setAttribute(
    'style',
    'position:fixed;top:16px;right:16px;z-index:2147483647;background:#fff;color:#111;border-radius:12px;' +
      'box-shadow:0 10px 40px rgba(0,0,0,.25);padding:16px 18px;width:300px;font:14px/1.45 -apple-system,system-ui,sans-serif',
  )
  box.innerHTML =
    '<div style="font-weight:700;letter-spacing:.06em;font-size:12px;margin-bottom:6px">BRUSHPRINT™</div>' +
    '<div id="bp-msg">Collecting pins. Keep this tab open…</div>' +
    '<div style="display:flex;gap:8px;margin-top:12px">' +
    '<button id="bp-send" style="display:none;flex:1;background:#111;color:#fff;border:0;border-radius:8px;padding:9px 12px;font-weight:600;cursor:pointer">Open in BrushPrint</button>' +
    '<button id="bp-stop" style="background:#fff;border:1px solid #ccc;border-radius:8px;padding:9px 12px;cursor:pointer">Stop</button></div>'
  document.body.appendChild(box)
  const msg = (t: string) => ((box.querySelector('#bp-msg') as HTMLElement).textContent = t)
  const sendBtn = box.querySelector('#bp-send') as HTMLButtonElement
  const stopBtn = box.querySelector('#bp-stop') as HTMLButtonElement

  const pins = new Map<string, any>()
  let stop = false
  stopBtn.onclick = () => {
    if (sendBtn.style.display !== 'none') {
      box.remove()
      w.__bpRunning = false
    }
    stop = true
  }

  // Pinterest lists suggested pins under a "More ideas" heading below the board. Stop there.
  const boundary = () => {
    const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,[role="heading"]')).filter((h) =>
      /^(more ideas|more like this|find (some|more) ideas)/i.test((h.textContent || '').trim()),
    )
    return hs.length ? hs[0].getBoundingClientRect().top + scrollY : Infinity
  }
  const expected = () => {
    const el = document.querySelector('[data-test-id="pin-count"]')
    const m = el && (el.textContent || '').replace(/,/g, '').match(/\d+/)
    return m ? +m[0] : 0
  }
  const pickBig = (img: HTMLImageElement) => {
    const ss = img.getAttribute('srcset') || ''
    const m736 = ss.match(/https:\/\/i\.pinimg\.com\/736x\/[^\s,]+/)
    if (m736) return m736[0]
    const orig = ss.match(/https:\/\/i\.pinimg\.com\/originals\/[^\s,]+/)
    if (orig) return orig[0]
    return (img.currentSrc || img.src).replace(/\/\d+x(\d+)?(_RS)?\//, '/736x/')
  }
  const collect = () => {
    const limit = boundary()
    document.querySelectorAll('a[href*="/pin/"]').forEach((a) => {
      const m = (a.getAttribute('href') || '').match(/\/pin\/([^/?#]+)/)
      if (!m || pins.has(m[1])) return
      const img = a.querySelector('img[src*="pinimg.com"]') as HTMLImageElement | null
      if (!img) return
      if (a.getBoundingClientRect().top + scrollY > limit) return
      pins.set(m[1], {
        id: m[1],
        image: pickBig(img),
        thumb: img.currentSrc || img.src,
        pinUrl: 'https://www.pinterest.com/pin/' + m[1] + '/',
        title: (img.alt || '').slice(0, 140),
      })
    })
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  ;(async () => {
    const total = expected()
    const started = Date.now()
    let still = 0
    let lastHeight = 0
    scrollTo(0, 0)
    await sleep(600)
    while (!stop && Date.now() - started < 15 * 60 * 1000) {
      collect()
      msg('Collecting pins: ' + pins.size + (total ? ' of about ' + total : '') + '. Keep this tab open…')
      if (boundary() < scrollY + innerHeight) {
        collect()
        break
      }
      scrollBy(0, Math.round(innerHeight * 0.85))
      await sleep(900)
      const h = document.documentElement.scrollHeight
      const atBottom = scrollY + innerHeight >= h - 10
      if (atBottom && h === lastHeight) {
        still++
        if (still >= 4) break
      } else still = 0
      lastHeight = h
    }
    collect()
    scrollTo(0, 0)
    const list = Array.from(pins.values())
    if (!list.length) {
      msg('No pins found. Make sure you’re on one of your boards, scrolled to the top, then try again.')
      stopBtn.textContent = 'Close'
      sendBtn.style.display = 'none'
      stop = true
      w.__bpRunning = false
      stopBtn.onclick = () => box.remove()
      return
    }
    msg('Found ' + list.length + ' pins. Click below to choose which ones to bring into BrushPrint.')
    stopBtn.textContent = 'Close'
    sendBtn.style.display = 'block'
    const boardName = (document.querySelector('[data-test-id="board-title"]')?.textContent || document.title || '').trim()
    window.addEventListener('message', (e) => {
      if (e.origin !== APP || !e.data || e.data.type !== 'bp-ready') return
      ;(e.source as Window).postMessage({ type: 'bp-pins', board: boardName, pins: list }, APP)
      msg('Sent ' + list.length + ' pins to BrushPrint. You can close this box.')
    })
    sendBtn.onclick = () => {
      // Backup in case the browser won't let the two tabs talk: put the list on the clipboard too
      try {
        navigator.clipboard.writeText(JSON.stringify({ type: 'bp-pins', board: boardName, pins: list })).catch(() => {})
      } catch (_) {}
      window.open(APP + '/import', '_blank')
    }
  })()
}

export function bookmarkletHref(appOrigin: string) {
  const code = `(${collector.toString()})(${JSON.stringify(appOrigin)})`
  return 'javascript:' + encodeURIComponent(code)
}
