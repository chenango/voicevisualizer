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

// Gap Map: organized by the three sides of Chelsea's triangle
export const GAP_SIDES: { side: string; items: { key: string; label: string; prompt: string }[] }[] = [
  {
    side: 'Signature Style',
    items: [
      {
        key: 'style',
        label: 'Style',
        prompt: 'If your painting were hung among your Style Inspiration, would a stranger spot it right away? What gives it away?',
      },
    ],
  },
  {
    side: 'Confident Technique',
    items: [
      { key: 'drawing', label: 'Drawing & value', prompt: 'How exact is their drawing, and what do they leave out? How light are their lights and how dark their darks, compared to yours?' },
      { key: 'color', label: 'Color', prompt: 'Warm or cool? Bright or muted? Where do their strongest colors sit, and where do yours?' },
      { key: 'paint', label: 'Brushwork & edges', prompt: 'Look at their brushstrokes, edges and how thick the paint is. Where is it loose, and where is it tight? Where is yours?' },
    ],
  },
  {
    side: 'Magnetic Compositions',
    items: [
      { key: 'composition', label: 'Composition', prompt: 'Where do they place the subject, and how much space is around it? How big are the big shapes? Where do yours differ?' },
      { key: 'reference', label: 'Reference', prompt: 'What would it take to set up and shoot references like theirs? The light, the model, the clothes, the setting?' },
    ],
  },
]
export const CATEGORIES = GAP_SIDES.flatMap((s) => s.items)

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
  const up1 = await supabase.storage.from(BUCKET).upload(path, full.blob, { contentType: 'image/jpeg' })
  if (up1.error) throw up1.error
  const up2 = await supabase.storage.from(BUCKET).upload(thumb_path, thumb.blob, { contentType: 'image/jpeg' })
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

// Signed URL cache
const urlCache = new Map<string, { url: string; exp: number }>()
export async function signUrls(paths: string[]): Promise<Record<string, string>> {
  const now = Date.now()
  const need = paths.filter((p) => !urlCache.has(p) || urlCache.get(p)!.exp < now)
  if (need.length) {
    for (let i = 0; i < need.length; i += 100) {
      const chunk = need.slice(i, i + 100)
      const { data } = await supabase.storage.from(BUCKET).createSignedUrls(chunk, 60 * 60 * 6)
      data?.forEach((d) => {
        if (d.signedUrl && d.path) urlCache.set(d.path, { url: d.signedUrl, exp: now + 1000 * 60 * 60 * 5 })
      })
    }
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

export const VSL_URL = 'https://youtu.be/jwwrb7TnZKA'

export type Project = { id: string; user_id: string; name: string; created_at: string }
export type Pick = { project_id: string; painting_id: string; status: 'keep' | 'skip'; created_at: string }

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
