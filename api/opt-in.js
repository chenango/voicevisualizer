// Adds a signed-in painter to GoHighLevel: creates or updates the contact
// by email, then adds the opt-in tag (without touching their other tags).
//
// Vercel environment variables:
//   GHL_PRIVATE_TOKEN  Private Integration token (contacts.write)
//   GHL_LOCATION_ID    GHL sub-account (location) ID
//   GHL_TAG            tag to add, e.g. voicevisualizer-optin
//   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY (already set for the app)

const GHL = 'https://services.leadconnectorhq.com'

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end()
  const { GHL_PRIVATE_TOKEN, GHL_LOCATION_ID } = process.env
  const tag = process.env.GHL_TAG || 'voicevisualizer-optin'
  if (!GHL_PRIVATE_TOKEN || !GHL_LOCATION_ID) return res.status(200).json({ skipped: 'GHL not configured' })

  // Confirm who is signed in, using their Supabase session
  const auth = req.headers.authorization || ''
  const userRes = await fetch(`${process.env.VITE_SUPABASE_URL}/auth/v1/user`, {
    headers: { authorization: auth, apikey: process.env.VITE_SUPABASE_ANON_KEY },
  })
  if (!userRes.ok) return res.status(401).json({ error: 'Not signed in' })
  const user = await userRes.json()
  if (!user?.email) return res.status(400).json({ error: 'No email' })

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
    body: JSON.stringify({ locationId: GHL_LOCATION_ID, email: user.email, source: 'Voice Visualizer™' }),
  })
  const upBody = await up.json().catch(() => ({}))
  const contactId = upBody?.contact?.id
  if (!up.ok || !contactId) {
    console.error('GHL upsert failed', up.status, upBody)
    return res.status(502).json({ error: 'GHL upsert failed' })
  }

  // 2. Add the tag on its own, which keeps existing tags
  const t = await fetch(`${GHL}/contacts/${contactId}/tags`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ tags: [tag] }),
  })
  if (!t.ok) {
    console.error('GHL tag failed', t.status, await t.text())
    return res.status(502).json({ error: 'GHL tag failed' })
  }
  return res.status(200).json({ ok: true })
}
