// Fetches an image for the app so painters can add paintings by link.
// Accepts a direct image URL, or a page URL (artist site, Instagram post)
// and looks for the page's og:image. Returns the image bytes.
import dns from 'node:dns/promises'
import net from 'node:net'

const MAX_BYTES = 15 * 1024 * 1024
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36'

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    )
  }
  const v = ip.toLowerCase()
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7))
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')
}

async function assertPublic(urlStr) {
  const u = new URL(urlStr)
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only web links work here.')
  const host = u.hostname
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address)
  if (!addrs.length || addrs.some(isPrivateIp)) throw new Error('That link can’t be reached.')
  return u
}

async function safeFetch(urlStr, hops = 0) {
  if (hops > 4) throw new Error('Too many redirects.')
  await assertPublic(urlStr)
  const res = await fetch(urlStr, {
    redirect: 'manual',
    headers: { 'user-agent': UA, accept: 'text/html,image/*;q=0.9,*/*;q=0.8' },
    signal: AbortSignal.timeout(10000),
  })
  if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
    return safeFetch(new URL(res.headers.get('location'), urlStr).toString(), hops + 1)
  }
  return { res, finalUrl: urlStr }
}

async function readLimited(res) {
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_BYTES) throw new Error('That image is too large.')
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

function findOgImage(html, base) {
  const patterns = [
    /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::secure_url)?["']/i,
    /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/i,
  ]
  for (const re of patterns) {
    const m = html.match(re)
    if (m) return new URL(m[1].replace(/&amp;/g, '&'), base).toString()
  }
  return null
}

export default async function handler(req, res) {
  const url = req.query.url
  if (!url || typeof url !== 'string') return res.status(400).json({ error: 'Missing link.' })
  try {
    let { res: r, finalUrl } = await safeFetch(url)
    if (!r.ok) throw new Error('That page didn’t load.')
    let type = r.headers.get('content-type') || ''
    if (type.includes('text/html')) {
      const html = (await readLimited(r)).toString('utf8')
      const img = findOgImage(html, finalUrl)
      if (!img) throw new Error('No image found on that page.')
      ;({ res: r } = await safeFetch(img))
      if (!r.ok) throw new Error('That image didn’t load.')
      type = r.headers.get('content-type') || ''
    }
    if (!type.startsWith('image/')) throw new Error('That link isn’t an image.')
    const buf = await readLimited(r)
    res.setHeader('content-type', type)
    res.setHeader('cache-control', 'no-store')
    return res.status(200).send(buf)
  } catch (e) {
    return res.status(422).json({ error: e.message || 'Couldn’t get that image.' })
  }
}
