// Lists the pins on a public Pinterest board so painters can pick which to import.
// Uses Pinterest's public board feeds (the embed-widget feed, then the RSS feed).
// Returns { pins: [{ id, image, thumb, pinUrl, title }] }

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36'
const PIN_HOST = /(^|\.)pinterest\.[a-z.]+$/i

async function resolveBoard(input) {
  let u = new URL(input)
  // pin.it short links redirect to the board
  if (u.hostname === 'pin.it') {
    const r = await fetch(u, { redirect: 'follow', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) })
    u = new URL(r.url)
  }
  if (!PIN_HOST.test(u.hostname)) throw new Error('That isn’t a Pinterest link.')
  const parts = u.pathname.split('/').filter(Boolean)
  if (parts[0] === 'pin') throw new Error('That’s a single pin. Paste the board’s link instead, or add the pin with the link box.')
  if (parts.length < 2) throw new Error('Paste the link to a board, like pinterest.com/yourname/boardname')
  return { user: decodeURIComponent(parts[0]), board: decodeURIComponent(parts[1]) }
}

const bigger = (url) => (url ? url.replace(/\/(\d+x|\d+x\d+(_RS)?)\//, '/736x/') : url)

async function fromWidget(user, board) {
  const url = `https://widgets.pinterest.com/v3/pidgets/boards/${encodeURIComponent(user)}/${encodeURIComponent(board)}/pins/`
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(10000) })
  if (!r.ok) return null
  const j = await r.json().catch(() => null)
  const pins = j?.data?.pins
  if (!Array.isArray(pins) || !pins.length) return null
  return pins
    .map((p) => {
      const imgs = p.images || {}
      const best = imgs['736x'] || imgs['564x'] || imgs['474x'] || imgs['237x'] || Object.values(imgs)[0]
      const small = imgs['237x'] || imgs['474x'] || best
      return best?.url
        ? {
            id: String(p.id),
            image: bigger(best.url),
            thumb: small.url,
            pinUrl: `https://www.pinterest.com/pin/${p.id}/`,
            title: (p.description || '').trim().slice(0, 140),
          }
        : null
    })
    .filter(Boolean)
}

async function fromRss(user, board) {
  const url = `https://www.pinterest.com/${encodeURIComponent(user)}/${encodeURIComponent(board)}.rss`
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) })
  if (!r.ok) return null
  const xml = await r.text()
  const items = xml.split('<item>').slice(1)
  const pins = items
    .map((it, i) => {
      const link = it.match(/<link>([^<]+)<\/link>/)?.[1]?.trim()
      const img = it.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1] || it.match(/src=&quot;([^&]+)&quot;/)?.[1]
      const title = it.match(/<title>(?:<!\[CDATA\[)?([^<\]]*)/)?.[1]?.trim() || ''
      if (!img) return null
      return { id: link || String(i), image: bigger(img), thumb: img, pinUrl: link || null, title: title.slice(0, 140) }
    })
    .filter(Boolean)
  return pins.length ? pins : null
}

export default async function handler(req, res) {
  const link = req.query.url
  if (!link || typeof link !== 'string') return res.status(400).json({ error: 'Paste a board link.' })
  try {
    const { user, board } = await resolveBoard(link)
    const pins = (await fromWidget(user, board).catch(() => null)) || (await fromRss(user, board).catch(() => null))
    if (!pins) {
      return res.status(404).json({
        error: 'Couldn’t read that board. Make sure it’s public (not a secret board) and the link is right.',
      })
    }
    res.setHeader('cache-control', 'no-store')
    return res.status(200).json({ pins })
  } catch (e) {
    return res.status(422).json({ error: e.message || 'Couldn’t read that board.' })
  }
}
