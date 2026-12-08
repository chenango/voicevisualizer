// Adds a signed-in painter to GoHighLevel: creates or updates the contact
// by email, then adds the opt-in tag (without touching their other tags).
//
// Vercel environment variables:
//   GHL_PRIVATE_TOKEN  Private Integration token (contacts.write)
//   GHL_LOCATION_ID    GHL sub-account (location) ID
//   GHL_TAG            tag to add, e.g. brushprint-optin
//   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY (already set for the app)

const GHL = 'https://services.leadconnectorhq.com'

// Other tools of Chelsea's that share this login can use this endpoint too.
// Each gets its own tag and Source. (Tag env vars are optional overrides.)
const TOOLS = {
  brushprint: { tags: () => [process.env.GHL_TAG || 'brushprint-optin'], source: 'BrushPrint™' },
  sightwise: { tags: () => [process.env.GHL_TAG_SIGHTWISE || 'sightwise-optin', 'int-instruction'], source: 'SightWise™' },
  decoder: { tags: () => [process.env.GHL_TAG || 'brushprint-optin', 'lm-decoder-optin', 'int-instruction'], source: 'Materials Decoder' },
  truswatch: { tags: () => [process.env.GHL_TAG_TRUSWATCH || 'truswatch-optin', 'int-instruction'], source: 'TruSwatch™' },
}
const ALLOWED_ORIGINS = ['https://sightwisedrawing.vercel.app', 'https://trueswatch.vercel.app']

export default async function handler(req, res) {
  const origin = req.headers.origin
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type')
  }
  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'POST') return res.status(405).end()
  const { GHL_PRIVATE_TOKEN, GHL_LOCATION_ID } = process.env
  if (!GHL_PRIVATE_TOKEN || !GHL_LOCATION_ID) return res.status(200).json({ skipped: 'GHL not configured' })

  // Confirm who is signed in, using their Supabase session
  const auth = req.headers.authorization || ''
  const userRes = await fetch(`${process.env.VITE_SUPABASE_URL}/auth/v1/user`, {
    headers: { authorization: auth, apikey: process.env.VITE_SUPABASE_ANON_KEY },
  })
  if (!userRes.ok) return res.status(401).json({ error: 'Not signed in' })
  const user = await userRes.json()
  if (!user?.email) return res.status(400).json({ error: 'No email' })

  // First name: from the painter's account, or from the sign-in form
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 50)
  let body = req.body
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      body = {}
    }
  }
  const firstName = clean(user.user_metadata?.first_name) || clean(body?.firstName)
  const tool = TOOLS[body?.tool] || TOOLS.brushprint
  const tags = tool.tags()

  const headers = {
    authorization: `Bearer ${GHL_PRIVATE_TOKEN}`,
    version: '2021-07-28',
    'content-type': 'application/json',
    accept: 'application/json',
  }

  // 1. Create or update the contact. No tags here: upsert would replace them.
  const up = await fetch(`${GHL}/contacts/upsert`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ locationId: GHL_LOCATION_ID, email: user.email }),
  })
  const upBody = await up.json().catch(() => ({}))
  const contactId = upBody?.contact?.id
  if (!up.ok || !contactId) {
    console.error('GHL upsert failed', up.status, upBody)
    return res.status(502).json({ error: 'GHL upsert failed' })
  }

  // 1b. Fill in first name and Source only where the contact doesn't have one
  //     yet, so nothing already in GHL is overwritten (Source keeps the
  //     painter's first lead magnet)
  let current = upBody?.contact || {}
  if (current.firstName === undefined || current.source === undefined) {
    const g = await fetch(`${GHL}/contacts/${contactId}`, { headers })
    const gBody = await g.json().catch(() => ({}))
    current = gBody?.contact || current
  }
  const fill = {}
  if (firstName && !clean(current.firstName)) fill.firstName = firstName
  if (!clean(current.source)) fill.source = tool.source
  if (Object.keys(fill).length) {
    const n = await fetch(`${GHL}/contacts/${contactId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(fill),
    })
    if (!n.ok) console.error('GHL fill-in failed', n.status, await n.text())
  }

  // 2. Add the tag on its own, which keeps existing tags
  const t = await fetch(`${GHL}/contacts/${contactId}/tags`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ tags }),
  })
  if (!t.ok) {
    console.error('GHL tag failed', t.status, await t.text())
    return res.status(502).json({ error: 'GHL tag failed' })
  }
  // The apps use the contact ID to link to the VSL with watch tracking
  return res.status(200).json({ ok: true, contactId })
}
