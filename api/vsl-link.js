// Returns the signed-in painter's GHL contact ID, so the apps can link to the
// VSL page as /vsl-portfolio-plan?cid=<id>. The VSL page only reports watch
// time to GHL when it knows the contact ID.
//
// Looks the contact up by email and changes nothing in GHL.
// Uses the same environment variables as opt-in.js.

const GHL = 'https://services.leadconnectorhq.com'
const ALLOWED_ORIGINS = ['https://sightwisedrawing.vercel.app', 'https://trueswatch.vercel.app']

export default async function handler(req, res) {
  const origin = req.headers.origin
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'authorization')
  }
  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'GET') return res.status(405).end()
  const { GHL_PRIVATE_TOKEN, GHL_LOCATION_ID } = process.env
  if (!GHL_PRIVATE_TOKEN || !GHL_LOCATION_ID) return res.status(200).json({ cid: null })

  const userRes = await fetch(`${process.env.VITE_SUPABASE_URL}/auth/v1/user`, {
    headers: { authorization: req.headers.authorization || '', apikey: process.env.VITE_SUPABASE_ANON_KEY },
  })
  if (!userRes.ok) return res.status(401).json({ error: 'Not signed in' })
  const user = await userRes.json()
  if (!user?.email) return res.status(200).json({ cid: null })

  const q = new URLSearchParams({ locationId: GHL_LOCATION_ID, email: user.email })
  const r = await fetch(`${GHL}/contacts/search/duplicate?${q}`, {
    headers: { authorization: `Bearer ${GHL_PRIVATE_TOKEN}`, version: '2021-07-28', accept: 'application/json' },
  })
  if (!r.ok) {
    console.error('GHL lookup failed', r.status, await r.text())
    return res.status(200).json({ cid: null })
  }
  const body = await r.json().catch(() => ({}))
  res.setHeader('Cache-Control', 'private, max-age=3600')
  return res.status(200).json({ cid: body?.contact?.id || null })
}
