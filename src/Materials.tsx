import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase, saveNotes, vslUrl, type Painting } from './lib'

// The Materials Decoder, folded into BrushPrint. Open to everyone (not a mentee tool).
// The research runs in the Decoder's own project, which keeps the API key and
// the instructions private. Painters get in with their BrushPrint sign-in.
// Reports save in profiles.notes.materials as SavedReport[].
const DECODER_API = 'https://materials-decoder.vercel.app/api/decode'
const MAX_SAVED = 30

type Source = { title?: string; url?: string }
type Item = { tag?: string; text?: string; sources?: Source[] }
type Report = { artist?: string; note?: string; palette_confirmed?: boolean; sections?: { title: string; items?: Item[] }[] }
type SavedReport = { artist: string; report: Report; at: string }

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
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [line, setLine] = useState(0)
  const [err, setErr] = useState('')
  const [openKey, setOpenKey] = useState<string | null>(null)
  const reportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    supabase
      .from('profiles')
      .select('notes')
      .eq('id', userId)
      .single()
      .then(({ data }) => {
        const list = ((data?.notes as any)?.materials as SavedReport[]) || []
        setSaved(list)
        if (list[0]) setOpenKey(norm(list[0].artist))
      })
  }, [userId])

  const done = new Set((saved || []).map((s) => norm(s.artist)))

  // Painters named on their boards that aren't decoded yet: Style Inspiration first, then the taste board
  const suggestions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const p of [...style, ...taste]) {
      const a = (p.artist || '').trim()
      if (a && !seen.has(norm(a))) seen.set(norm(a), a)
    }
    return [...seen.entries()].filter(([k]) => !done.has(k)).map(([, a]) => a).slice(0, 24)
  }, [style, taste, saved])

  const show = (k: string) => {
    setOpenKey(k)
    setTimeout(() => reportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  async function decode(artist: string) {
    artist = artist.replace(/\s+/g, ' ').trim()
    if (artist.length < 2 || busy) return
    const existing = (saved || []).find((s) => norm(s.artist) === norm(artist))
    if (existing) {
      setName('')
      return show(norm(existing.artist))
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
      if (!r.ok) throw new Error(body.error || 'The research didn’t finish. Try again in a minute.')
      const report = body as Report
      const entry: SavedReport = { artist: report.artist || artist, report, at: new Date().toISOString() }
      const next = [entry, ...(saved || []).filter((s) => norm(s.artist) !== norm(entry.artist))].slice(0, MAX_SAVED)
      setSaved(next)
      setName('')
      show(norm(entry.artist))
      const e = await saveNotes(userId, { materials: next })
      if (e) setErr('The report is here, but it didn’t save to your account. Check your connection.')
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
    setOpenKey(next[0] ? norm(next[0].artist) : null)
    await saveNotes(userId, { materials: next })
  }

  const current = (saved || []).find((s) => norm(s.artist) === openKey)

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
        </div>

        {saved && saved.length > 0 && (
          <>
            <p className="mat-sub">Saved. Tap a painter to see their report again:</p>
            <div className="chips">
              {saved.map((s) => {
                const k = norm(s.artist)
                return (
                  <button
                    type="button"
                    key={k}
                    className={`chip ${openKey === k ? 'on' : ''}`}
                    onClick={() => show(k)}
                    aria-pressed={openKey === k}
                  >
                    {s.artist}
                  </button>
                )
              })}
            </div>
          </>
        )}

        {suggestions.length > 0 ? (
          <>
            <p className="mat-sub">From your boards, not decoded yet:</p>
            <div className="chips">
              {suggestions.map((a) => (
                <button type="button" key={a} className="chip mat-new" onClick={() => decode(a)} disabled={!!busy}>
                  {a}
                </button>
              ))}
            </div>
          </>
        ) : (
          saved?.length === 0 && (
            <p className="mat-sub">
              Tip: open any painting on your boards and add the artist’s name. Those painters show up here, ready to
              decode.
            </p>
          )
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

      <div ref={reportRef} />
      {saved === null ? (
        <p className="intro">Loading your reports…</p>
      ) : (
        current && (
          <div className="mat-card open">
            <div className="mat-head">
              <span className="mat-name">{current.artist}</span>
              <button type="button" className="btn ghost sm" onClick={() => remove(current.artist)}>
                Remove
              </button>
            </div>
            <ReportView r={current.report} name={current.artist} isMentee={isMentee} />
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
            <a
              href={vslUrl('materials_cta')}
              onClick={(e) => (e.currentTarget.href = vslUrl('materials_cta'))}
              target="_blank"
              rel="noopener"
            >
              check this out to learn more.
            </a>
          </p>
        </div>
      )}
    </div>
  )
}
