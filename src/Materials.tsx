import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase, saveNotes, type Painting } from './lib'

// The Materials Decoder, folded into BrushPrint. Open to everyone (not a mentee tool).
// The research runs in the Decoder's own project, which keeps the API key and
// the instructions private. Painters get in with their BrushPrint sign-in.
// Reports save in profiles.notes.materials as SavedReport[].
const DECODER_API = 'https://materials-decoder.vercel.app/api/decode'
const BOOTCAMP =
  'https://www.allaprimabootcamp.com/collective?utm_source=brushprint&utm_medium=app&utm_campaign=materials_cta'
const MAX_SAVED = 30

type Source = { title?: string; url?: string }
type Item = { tag?: string; text?: string; sources?: Source[] }
type Report = { artist?: string; note?: string; palette_confirmed?: boolean; sections?: { title: string; items?: Item[] }[] }
type SavedReport = { artist: string; report: Report; at: string }
// Painters saved to decode later live in profiles.notes.materials_later as string[]

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim()
const safeUrl = (u?: string) => (/^https?:\/\//i.test(u || '') ? u! : null)

const LOADING = [
  'Searching interviews, demos and supply lists…',
  'Checking it’s the right painter…',
  'Sorting what they said from what others reported…',
  'Almost there. Good research takes a minute…',
]

export function MaterialsStep({
  style,
  taste,
  userId,
  isMentee,
}: {
  style: Painting[]
  taste: Painting[]
  userId: string
  isMentee: boolean
}) {
  const [saved, setSaved] = useState<SavedReport[] | null>(null)
  const [later, setLater] = useState<string[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [line, setLine] = useState(0)
  const [err, setErr] = useState('')
  const [openKey, setOpenKey] = useState<string | null>(null)
  const topRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    supabase
      .from('profiles')
      .select('notes')
      .eq('id', userId)
      .single()
      .then(({ data }) => {
        const list = ((data?.notes as any)?.materials as SavedReport[]) || []
        setSaved(list)
        setLater(((data?.notes as any)?.materials_later as string[]) || [])
        if (list[0]) setOpenKey(norm(list[0].artist))
      })
  }, [userId])

  // Painters named on their boards: Style Inspiration first, then the rest of their taste board
  const suggestions = useMemo(() => {
    const seen = new Map<string, { name: string; n: number }>()
    for (const p of [...style, ...taste]) {
      const a = (p.artist || '').trim()
      if (!a) continue
      const k = norm(a)
      const cur = seen.get(k)
      if (cur) cur.n++
      else seen.set(k, { name: a, n: 1 })
    }
    return [...seen.values()].slice(0, 24)
  }, [style, taste])

  const done = new Set((saved || []).map((s) => norm(s.artist)))

  async function setLaterList(next: string[]) {
    setLater(next)
    await saveNotes(userId, { materials_later: next })
  }
  function saveForLater(artist: string) {
    artist = artist.replace(/\s+/g, ' ').trim()
    if (artist.length < 2) return
    if (!later.some((a) => norm(a) === norm(artist))) setLaterList([artist, ...later].slice(0, 50))
    setName('')
  }

  async function decode(artist: string) {
    artist = artist.replace(/\s+/g, ' ').trim()
    if (artist.length < 2 || busy) return
    const existing = (saved || []).find((s) => norm(s.artist) === norm(artist))
    if (existing) {
      setOpenKey(norm(existing.artist))
      return
    }
    setErr('')
    setBusy(artist)
    setLine(0)
    const tick = window.setInterval(() => setLine((i) => Math.min(i + 1, LOADING.length - 1)), 12000)
    try {
      const { data } = await supabase.auth.getSession()
      const token = data.session?.access_token
      const r = await fetch(DECODER_API, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ artist }),
      })
      const body = await r.json().catch(() => ({}))
      if (r.status === 401) throw new Error('Your sign-in expired. Refresh the page and try again.')
      if (r.status === 429) {
        if (!later.some((a) => norm(a) === norm(artist))) setLaterList([artist, ...later].slice(0, 50))
        throw new Error((body.error || 'That’s today’s limit.') + ` ${artist} is saved below, so you can decode them then.`)
      }
      if (!r.ok) throw new Error(body.error || 'The research didn’t finish. Try again in a minute.')
      const report = body as Report
      const entry: SavedReport = { artist: report.artist || artist, report, at: new Date().toISOString() }
      const next = [entry, ...(saved || []).filter((s) => norm(s.artist) !== norm(entry.artist))].slice(0, MAX_SAVED)
      setSaved(next)
      setOpenKey(norm(entry.artist))
      setName('')
      const nextLater = later.filter((a) => norm(a) !== norm(artist) && norm(a) !== norm(entry.artist))
      if (nextLater.length !== later.length) setLater(nextLater)
      const e = await saveNotes(userId, { materials: next, materials_later: nextLater })
      if (e) setErr('The report is here, but it didn’t save to your account. Check your connection.')
      topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } catch (e: any) {
      setErr(e?.message || 'Something went wrong. Try again.')
    } finally {
      clearInterval(tick)
      setBusy(null)
    }
  }

  async function remove(artist: string) {
    const next = (saved || []).filter((s) => norm(s.artist) !== norm(artist))
    setSaved(next)
    await saveNotes(userId, { materials: next })
  }

  return (
    <div className="materials">
      <h1>Decode their materials</h1>
      <p className="intro">
        Pick a painter from your Style Inspiration and see what’s actually on their palette, plus their brushes, surfaces
        and medium, and how sure we can be about each one. Once your materials match, what’s left between you and the
        work you love is skill, and skill can be trained.
      </p>

      <form
        className="mat-form"
        onSubmit={(e) => {
          e.preventDefault()
          decode(name)
        }}
      >
        <label htmlFor="mat-artist">Which painter?</label>
        <div className="mat-row">
          <input
            id="mat-artist"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Quang Ho"
            autoComplete="off"
            maxLength={80}
            disabled={!!busy}
          />
          <button className="btn primary" disabled={!!busy || name.trim().length < 2}>
            Decode
          </button>
          <button
            type="button"
            className="btn"
            disabled={name.trim().length < 2}
            onClick={() => saveForLater(name)}
            title="Keep this name here to decode another time"
          >
            Save for later
          </button>
        </div>
        {later.length > 0 && (
          <>
            <p className="mat-sub">Saved for later:</p>
            <div className="chips">
              {later.map((a) => (
                <span className="chip mat-later" key={a}>
                  <button type="button" onClick={() => decode(a)} disabled={!!busy} title={`Decode ${a}`}>
                    {a}
                  </button>
                  <button
                    type="button"
                    className="mat-x"
                    aria-label={`Remove ${a}`}
                    onClick={() => setLaterList(later.filter((x) => x !== a))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </>
        )}
        {suggestions.length > 0 ? (
          <>
            <p className="mat-sub">From your boards:</p>
            <div className="chips">
              {suggestions.map((s) => (
                <button
                  type="button"
                  key={s.name}
                  className={`chip ${done.has(norm(s.name)) ? 'on' : ''}`}
                  onClick={() => decode(s.name)}
                  disabled={!!busy}
                  title={done.has(norm(s.name)) ? 'Already decoded: tap to open' : `Decode ${s.name}`}
                >
                  {s.name}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p className="mat-sub">
            Tip: open any painting on your boards and add the artist’s name. Those painters show up here, ready to decode.
          </p>
        )}
        <Legend />
        {err && <p className="mat-err">{err}</p>}
      </form>

      {busy && (
        <div className="mat-loading">
          <span className="mat-dot" />
          <span>
            <strong>{busy}</strong>: {LOADING[line]}
          </span>
        </div>
      )}

      <div ref={topRef} />
      {saved === null ? (
        <p className="intro">Loading your reports…</p>
      ) : (
        saved.length > 0 && (
          <div className="mat-list">
            {saved.map((s) => {
              const k = norm(s.artist)
              const isOpen = openKey === k
              return (
                <div className={`mat-card ${isOpen ? 'open' : ''}`} key={k}>
                  <button type="button" className="mat-head" onClick={() => setOpenKey(isOpen ? null : k)}>
                    <span className="mat-name">{s.artist}</span>
                    <span className="mat-when">{isOpen ? 'Hide' : 'Show'}</span>
                  </button>
                  {isOpen && (
                    <>
                      <ReportView r={s.report} name={s.artist} isMentee={isMentee} />
                      <button type="button" className="btn ghost sm" onClick={() => remove(s.artist)}>
                        Remove this report
                      </button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        )
      )}
      <p className="mat-fine">Research is pulled from public sources and can miss things. Always check the links.</p>
    </div>
  )
}

function Legend() {
  return (
    <div className="mat-legend">
      <span>
        <span className="mat-tag Confirmed">Confirmed</span>they said it themselves
      </span>
      <span>
        <span className="mat-tag Reported">Reported</span>a credible secondhand source
      </span>
      <span>
        <span className="mat-tag none">Not confirmed</span>nothing found
      </span>
    </div>
  )
}

function ReportView({ r, name, isMentee }: { r: Report; name: string; isMentee: boolean }) {
  const sections = (r.sections || []).filter((s) => s.items?.length)
  return (
    <div className="mat-report">
      {r.note && <p className="mat-note">{r.note}</p>}
      {sections.map((s) => (
        <div className="mat-section" key={s.title}>
          <h3>{s.title}</h3>
          {s.items!.map((it, i) => {
            const tag = it.tag === 'Confirmed' || it.tag === 'Reported' ? it.tag : 'Not confirmed'
            const links = (it.sources || []).filter((src) => safeUrl(src.url))
            return (
              <div className="mat-item" key={i}>
                <span className={`mat-tag ${tag === 'Not confirmed' ? 'none' : tag}`}>{tag}</span>
                {it.text}
                {links.length > 0 && (
                  <div className="mat-sources">
                    {links.map((src, j) => (
                      <span key={j}>
                        {j > 0 && ' · '}
                        <a href={safeUrl(src.url)!} target="_blank" rel="noopener noreferrer">
                          {src.title || 'Source'}
                        </a>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ))}
      {sections.length > 0 && isMentee && !r.palette_confirmed && (
        <p className="mat-note">
          I couldn’t confirm {name}’s full palette. That’s common: most painters never publish one. This one is better
          decoded from the paintings themselves.
        </p>
      )}
      {sections.length > 0 && !isMentee && (
        <div className="mat-close">
          {!r.palette_confirmed && (
            <p>
              I couldn’t confirm {name}’s full palette. That’s common: most painters never publish one. This one is
              better decoded from the paintings themselves.
            </p>
          )}
          <p>
            {r.palette_confirmed ? 'Getting the right materials is step one. ' : ''}Want help building a whole series of
            exhibition-quality portraits? We do this (and a whole lot more) inside the Alla Prima Bootcamp:{' '}
            <a href={BOOTCAMP} target="_blank" rel="noopener">
              check this out to learn more.
            </a>
          </p>
        </div>
      )}
    </div>
  )
}
