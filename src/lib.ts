import { createClient } from '@supabase/supabase-js'

export const APP_NAME = 'BrushPrint™'
export const TAGLINE = 'See your artistic voice'

const url = import.meta.env.VITE_SUPABASE_URL as string
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string
export const configured = Boolean(url && key)
export const supabase = createClient(url || 'http://localhost', key || 'missing')

export const BUCKET = 'paintings'

export type Board = 'taste' | 'portfolio'
export type Painting = {
  id: string
  user_id: string
  board: Board
  path: string
  thumb_path: string
  width: number | null
  height: number | null
  source_url: string | null
  artist: string | null
  style_status: 'keep' | 'skip' | null
  style_order: number | null
  phash?: string | null
  created_at: string
}

export const BOOTCAMP_URL = 'https://www.allaprimabootcamp.com/'

// Gap Map: describe the Style Inspiration first (left box), then compare your own work (right box).
// Notes keys: `${key}_see` and `${key}_gap`. Older single notes were saved under the bare key.
export type GapItem = { key: string; label: string; see: string; gap: string }
export const GAP_GROUPS: { group: string; hint: string; items: GapItem[] }[] = [
  {
    group: 'The reference',
    hint: 'When in doubt, imagine you’re looking for the reference photos these paintings were made from. What would those photos have to look like?',
    items: [
      {
        key: 'subject',
        label: 'Subject & setting',
        see: 'What subjects do you see? Indoors or outdoors? What season? What are people wearing, and how alike do the models look?',
        gap: 'How do the subjects and settings in your work compare? Where are they already alike?',
      },
      {
        key: 'light',
        label: 'Light',
        see: 'Where does the light come from? Is it warm or cool? Bright and direct, or soft?',
        gap: 'How does the light in your paintings differ? Where is it already similar?',
      },
      {
        key: 'composition',
        label: 'Composition',
        see: 'Where is the subject placed, and how much space is around it? How much background is there, and how literal is it?',
        gap: 'How are your compositions different? Where are they already alike?',
      },
    ],
  },
  {
    group: 'The painting',
    hint: 'What the painters did with the paint, beyond what was in the reference.',
    items: [
      {
        key: 'drawing',
        label: 'Drawing & value',
        see: 'How exact is the drawing, and what is left out? How light are the lights, and how dark are the darks?',
        gap: 'How does your drawing and value compare?',
      },
      {
        key: 'color',
        label: 'Color',
        see: 'What colors do you see in your inspiration? Warm or cool? Bright or muted? Where are the strongest colors?',
        gap: 'What differences do you see between the color on your board and the color in your work?',
      },
      {
        key: 'paint',
        label: 'Brushwork & paint',
        see: 'Look at the brushstrokes, edges and how thick the paint is. Where is it loose, and where is it tight?',
        gap: 'How does your brushwork compare? Where is yours already like theirs?',
      },
    ],
  },
]
export const GAP_PLAN = {
  key: 'plan',
  label: 'What this means for your next steps',
  prompt:
    'Which compositions should you study? Is there a change in subject matter? Brushwork you want to practice? A palette shift, or color practice? Keep it concrete and actionable.',
}
// notes from the earlier Gap Map that have no new home
export const LEGACY_GAP = [
  { key: 'style', label: 'Style' },
  { key: 'reference', label: 'Reference' },
]
export const gapNote = (notes: Record<string, any>, key: string, side: 'see' | 'gap') =>
  (notes[`${key}_${side}`] ?? (side === 'gap' && typeof notes[key] === 'string' ? notes[key] : '')) as string

// Merge a patch into the painter's notes without overwriting keys another screen saved.
export async function saveNotes(userId: string, patch: Record<string, any>) {
  const { data, error } = await supabase.from('profiles').select('notes').eq('id', userId).single()
  if (error) return error
  const merged = { ...((data?.notes as Record<string, any>) || {}), ...patch }
  const res = await supabase.from('profiles').update({ notes: merged }).eq('id', userId)
  return res.error
}

// Guide paintings: picked from the Style Inspiration for each section of the Bootcamp
export const GUIDE_TOPICS: { key: string; label: string; prompt: string; optional?: boolean }[] = [
  {
    key: 'drawing',
    label: 'Drawing',
    prompt: 'Pick paintings where getting the drawing accurate would be really important, where a drawing error would be high stakes. A portrait is a great example.',
  },
  {
    key: 'value',
    label: 'Value',
    prompt: 'Pick paintings where the form or dimensionality is really subtle, or really bold.',
  },
  {
    key: 'color',
    label: 'Color',
    prompt: 'Pick paintings with the kind of color you want in your own work.',
  },
  {
    key: 'brushwork',
    label: 'Brushwork',
    prompt: 'Pick paintings with the edges, mark making and brushwork you want in your own work.',
  },
  {
    key: 'composition',
    label: 'Composition',
    prompt: 'Pick compositions you’d be excited to paint that also seem the most straightforward. Usually that’s a single subject without much background.',
  },
  {
    key: 'stretch',
    label: 'Stretch goal',
    prompt: 'Optional: pick the composition most in line with where you’re headed, even if it’s more ambitious.',
    optional: true,
  },
]
export const GUIDE_MAX = 10
export type Guides = Record<string, string[]>

// ---------- image processing ----------

async function toBitmap(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions)
  } catch {
    const img = new Image()
    img.src = URL.createObjectURL(blob)
    await img.decode()
    return img
  }
}

function resize(src: ImageBitmap | HTMLImageElement, maxEdge: number, quality: number): Promise<{ blob: Blob; w: number; h: number }> {
  const sw = src.width
  const sh = src.height
  const scale = Math.min(1, maxEdge / Math.max(sw, sh))
  const w = Math.round(sw * scale)
  const h = Math.round(sh * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, w, h)
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve({ blob: b, w, h }) : reject(new Error('Could not process image'))), 'image/jpeg', quality),
  )
}

// ---------- duplicate detection ----------
// A "difference hash": the picture shrunk to 9x8 grey pixels, one bit per left/right brightness step.
// Copies of the same painting at different sizes give nearly the same 64 bits. We also hash the
// centre 84% of the picture, so a copy with a slightly cropped edge still matches.

function dhash(src: CanvasImageSource, sw: number, sh: number, inset = 0): string {
  const c = document.createElement('canvas')
  c.width = 9
  c.height = 8
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  const dx = sw * inset
  const dy = sh * inset
  ctx.drawImage(src, dx, dy, sw - 2 * dx, sh - 2 * dy, 0, 0, 9, 8)
  const d = ctx.getImageData(0, 0, 9, 8).data
  const g = (x: number, y: number) => {
    const i = (y * 9 + x) * 4
    return d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
  }
  let hex = ''
  for (let y = 0; y < 8; y++) {
    let byte = 0
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (g(x, y) > g(x + 1, y) ? 1 : 0)
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

export function imageHash(src: CanvasImageSource, w: number, h: number) {
  return dhash(src, w, h, 0) + ':' + dhash(src, w, h, 0.08)
}

function hamming(a: string, b: string) {
  let n = 0
  for (let i = 0; i < 16; i += 2) {
    let x = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16)
    while (x) {
      n += x & 1
      x >>= 1
    }
  }
  return n
}

export function hashDistance(h1: string, h2: string) {
  const [f1, c1] = h1.split(':')
  const [f2, c2] = h2.split(':')
  return Math.min(hamming(f1, f2), hamming(c1, c2), hamming(f1, c2), hamming(c1, f2))
}

export const SAME_IMAGE = 6 // skipped automatically on import
export const LOOKS_ALIKE = 12 // shown in Find duplicates for the painter to decide

// Shared during one batch of imports so parallel uploads don't both add the same picture
export type HashIndex = { id: string | null; board: Board; hash: string; area: number }[]

export type AddResult =
  | { kind: 'added'; painting: Painting }
  | { kind: 'replaced'; painting: Painting }
  | { kind: 'duplicate' }

export async function addPainting(
  userId: string,
  board: Board,
  file: Blob,
  sourceUrl?: string | null,
  index?: HashIndex,
): Promise<AddResult> {
  const bmp = await toBitmap(file)
  const hash = imageHash(bmp, bmp.width, bmp.height)
  const full = await resize(bmp, 1600, 0.82)
  const area = full.w * full.h

  let replaceId: string | null = null
  if (index) {
    // check and claim in one step (no await in between), so parallel imports can't both add it
    const match = index.find((e) => e.board === board && hashDistance(e.hash, hash) <= SAME_IMAGE)
    if (match) {
      if (!match.id || area < match.area * 1.3) return { kind: 'duplicate' }
      replaceId = match.id // this copy is noticeably sharper: swap it in
      match.area = area
      match.hash = hash
    } else {
      index.push({ id: null, board, hash, area })
    }
  }

  const thumb = await resize(bmp, 640, 0.8)
  const id = crypto.randomUUID()
  const path = `${userId}/${id}.jpg`
  const thumb_path = `${userId}/${id}_t.jpg`
  const up1 = await supabase.storage.from(BUCKET).upload(path, full.blob, { contentType: 'image/jpeg', cacheControl: IMAGE_CACHE })
  if (up1.error) throw up1.error
  const up2 = await supabase.storage.from(BUCKET).upload(thumb_path, thumb.blob, { contentType: 'image/jpeg', cacheControl: IMAGE_CACHE })
  if (up2.error) throw up2.error

  if (replaceId) {
    const { data: old } = await supabase.from('paintings').select('*').eq('id', replaceId).single()
    const patch: Partial<Painting> = { path, thumb_path, width: full.w, height: full.h, phash: hash }
    if (!old?.source_url && sourceUrl) patch.source_url = sourceUrl
    const { data, error } = await supabase.from('paintings').update(patch).eq('id', replaceId).select().single()
    if (error) throw error
    if (old) await supabase.storage.from(BUCKET).remove([old.path, old.thumb_path])
    return { kind: 'replaced', painting: data as Painting }
  }

  const row = { id, user_id: userId, board, path, thumb_path, width: full.w, height: full.h, source_url: sourceUrl || null }
  let { data, error } = await supabase.from('paintings').insert({ ...row, phash: hash }).select().single()
  if (error && /phash/i.test(error.message)) {
    // database not updated for fingerprints yet: save without one
    ;({ data, error } = await supabase.from('paintings').insert(row).select().single())
  }
  if (error) throw error
  if (index) {
    const mine = index.find((e) => e.id === null && e.hash === hash && e.board === board)
    if (mine) mine.id = id
  }
  return { kind: 'added', painting: data as Painting }
}

// Fingerprint an image that's already saved (for paintings added before fingerprints existed)
export async function hashFromUrl(url: string) {
  const r = await fetch(url)
  const bmp = await toBitmap(await r.blob())
  return imageHash(bmp, bmp.width, bmp.height)
}

export async function fetchImageByLink(link: string): Promise<Blob> {
  const r = await fetch(`/api/fetch-image?url=${encodeURIComponent(link)}`)
  if (!r.ok) {
    let msg = 'Couldn’t get that image.'
    try {
      msg = (await r.json()).error || msg
    } catch {}
    throw new Error(msg)
  }
  return r.blob()
}

export function isInstagram(link: string) {
  try {
    return /(^|\.)instagram\.com$/.test(new URL(link).hostname)
  } catch {
    return false
  }
}

export function looksLikeUrl(s: string) {
  return /^https?:\/\/\S+$/i.test(s.trim())
}

export function hostOf(link: string | null) {
  if (!link) return ''
  try {
    return new URL(link).hostname.replace(/^www\./, '')
  } catch {
    return link
  }
}

// Saved images never change (a replaced painting gets a new file), so browsers may keep them for a year.
const IMAGE_CACHE = '31536000'

// Signed URL cache. Links are signed for 7 days and reused for 6, and kept in localStorage,
// so a returning painter gets the same links and their browser serves the images it already has
// instead of downloading every painting again (each download counts against Supabase egress).
const SIGN_SECONDS = 60 * 60 * 24 * 7
const REUSE_MS = 1000 * 60 * 60 * 24 * 6
const URL_KEY = 'bp-signed-urls'
const urlCache = new Map<string, { url: string; exp: number }>()
let urlCacheLoaded = false
function loadUrlCache() {
  if (urlCacheLoaded) return
  urlCacheLoaded = true
  try {
    const saved = JSON.parse(localStorage.getItem(URL_KEY) || '{}') as Record<string, { url: string; exp: number }>
    const now = Date.now()
    Object.entries(saved).forEach(([k, v]) => {
      if (v && typeof v.url === 'string' && v.exp > now) urlCache.set(k, v)
    })
  } catch {
    /* storage unavailable: links just last for this visit */
  }
}
function saveUrlCache() {
  try {
    const now = Date.now()
    const out: Record<string, { url: string; exp: number }> = {}
    urlCache.forEach((v, k) => {
      if (v.exp > now) out[k] = v
    })
    localStorage.setItem(URL_KEY, JSON.stringify(out))
  } catch {
    /* storage full or blocked: fine, links are still cached in memory */
  }
}
export async function signUrls(paths: string[]): Promise<Record<string, string>> {
  loadUrlCache()
  const now = Date.now()
  const need = [...new Set(paths.filter((p) => !urlCache.has(p) || urlCache.get(p)!.exp < now))]
  if (need.length) {
    for (let i = 0; i < need.length; i += 100) {
      const chunk = need.slice(i, i + 100)
      const { data } = await supabase.storage.from(BUCKET).createSignedUrls(chunk, SIGN_SECONDS)
      data?.forEach((d) => {
        if (d.signedUrl && d.path) urlCache.set(d.path, { url: d.signedUrl, exp: now + REUSE_MS })
      })
    }
    saveUrlCache()
  }
  const out: Record<string, string> = {}
  paths.forEach((p) => {
    const c = urlCache.get(p)
    if (c) out[p] = c.url
  })
  return out
}

export function isPinterestBoard(link: string) {
  try {
    const u = new URL(link.trim())
    if (u.hostname === 'pin.it') return true
    if (!/(^|\.)pinterest\.[a-z.]+$/i.test(u.hostname)) return false
    const parts = u.pathname.split('/').filter(Boolean)
    return parts.length >= 2 && parts[0] !== 'pin'
  } catch {
    return false
  }
}

export type BoardPin = { id: string; image: string; thumb: string; pinUrl: string | null; title: string }

export async function fetchPinterestBoard(link: string): Promise<BoardPin[]> {
  const r = await fetch(`/api/pinterest-board?url=${encodeURIComponent(link.trim())}`)
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || 'Couldn’t read that board.')
  return j.pins
}

// The Bootcamp VSL page. With ?cid=<GHL contact ID> it reports watch time to GHL.
const VSL_PAGE = 'https://www.allaprimabootcamp.com/vsl-portfolio-plan'
const CID_KEY = 'apb_cid'

export function vslUrl(campaign: string) {
  const p = new URLSearchParams({ utm_source: 'brushprint', utm_medium: 'app', utm_campaign: campaign })
  try {
    const cid = localStorage.getItem(CID_KEY)
    if (cid) p.set('cid', cid)
  } catch {}
  return `${VSL_PAGE}?${p}`
}

export function saveCid(cid: unknown) {
  if (typeof cid !== 'string' || !cid) return
  try {
    localStorage.setItem(CID_KEY, cid)
  } catch {}
}

/** Looks up the painter's GHL contact ID once, for VSL watch tracking. */
export async function loadCid(accessToken: string) {
  try {
    if (localStorage.getItem(CID_KEY)) return
  } catch {}
  try {
    const r = await fetch('/api/vsl-link', { headers: { authorization: `Bearer ${accessToken}` } })
    if (r.ok) saveCid((await r.json())?.cid)
  } catch {}
}

export type Project = { id: string; user_id: string; name: string; created_at: string }
export type Pick = { project_id: string; painting_id: string; status: 'keep' | 'skip'; created_at: string; position?: number | null }

export function parsePinsPayload(data: any): { board: string; pins: BoardPin[] } | null {
  if (!data || data.type !== 'bp-pins' || !Array.isArray(data.pins)) return null
  const pins: BoardPin[] = data.pins
    .filter((p: any) => p && typeof p.image === 'string' && /^https:\/\/i\.pinimg\.com\//.test(p.image))
    .slice(0, 3000)
    .map((p: any) => ({
      id: String(p.id || p.image),
      image: p.image,
      thumb: typeof p.thumb === 'string' && /^https:\/\/i\.pinimg\.com\//.test(p.thumb) ? p.thumb : p.image,
      pinUrl: typeof p.pinUrl === 'string' && /^https:\/\/www\.pinterest\.com\/pin\//.test(p.pinUrl) ? p.pinUrl : null,
      title: typeof p.title === 'string' ? p.title.slice(0, 140) : '',
    }))
  return pins.length ? { board: typeof data.board === 'string' ? data.board.slice(0, 120) : '', pins } : null
}
