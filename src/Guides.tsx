import { useEffect, useRef, useState } from 'react'
import { supabase, saveNotes, GUIDE_TOPICS, GUIDE_MAX, type Guides, type Painting } from './lib'
import { Thumb } from './App'

// ---------------------------------------------------------------------------
// Guide Paintings: pick paintings from the Style Inspiration for each section
// of the Bootcamp, then filter by section when you come back to them.
// Saved in profiles.notes.guides as { topicKey: paintingId[] }.
// ---------------------------------------------------------------------------

function useTileSize() {
  const [size, setSize] = useState<number>(() => {
    const v = Number(localStorage.getItem('sb_guide_size'))
    return v >= 70 && v <= 260 ? v : 130
  })
  useEffect(() => {
    try {
      localStorage.setItem('sb_guide_size', String(size))
    } catch {}
  }, [size])
  const control = (
    <label className="size-control">
      <span>Smaller</span>
      <input type="range" min={70} max={260} step={10} value={size} onChange={(e) => setSize(Number(e.target.value))} />
      <span>Bigger</span>
    </label>
  )
  return [size, control] as const
}

type View = { kind: 'intro' } | { kind: 'overview' } | { kind: 'pick'; i: number; single: boolean }

export function GuidesStep({
  style,
  urls,
  userId,
  onOpen,
  goCut,
}: {
  style: Painting[]
  urls: Record<string, string>
  userId: string
  onOpen: (p: Painting) => void
  goCut: () => void
}) {
  const [guides, setGuides] = useState<Guides | null>(null)
  const [view, setView] = useState<View>({ kind: 'intro' })
  const [size, sizeControl] = useTileSize()
  const [status, setStatus] = useState('')
  const timer = useRef<number>()

  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [view])

  useEffect(() => {
    supabase
      .from('profiles')
      .select('notes')
      .eq('id', userId)
      .single()
      .then(({ data }) => {
        const g = ((data?.notes as any)?.guides as Guides) || {}
        setGuides(g)
        if (Object.values(g).some((ids) => ids?.length)) setView({ kind: 'overview' })
      })
  }, [userId])

  const styleIds = new Set(style.map((p) => p.id))
  const picked = (key: string) => (guides?.[key] || []).filter((id) => styleIds.has(id))

  const persist = (g: Guides) => {
    setStatus('Saving…')
    clearTimeout(timer.current)
    timer.current = window.setTimeout(async () => {
      const err = await saveNotes(userId, { guides: g })
      setStatus(err ? 'Didn’t save. Check your connection.' : 'Saved')
    }, 600)
  }

  const toggle = (key: string, id: string) => {
    if (!guides) return
    const cur = picked(key)
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= GUIDE_MAX ? cur : [...cur, id]
    const g = { ...guides, [key]: next }
    setGuides(g)
    persist(g)
  }

  if (!guides) return <div className="center-msg">Loading your guide paintings…</div>

  if (!style.length)
    return (
      <section>
        <h1>Choose your guide paintings</h1>
        <p className="intro">Curate your Style Inspiration first, then come back to choose your guide paintings.</p>
        <button className="btn" onClick={goCut}>
          Go to Style Inspiration
        </button>
      </section>
    )

  if (view.kind === 'intro')
    return (
      <section>
        <h1>Choose your guide paintings</h1>
        <p className="intro">
          For each section of the Bootcamp, you’ll pick a few paintings from your Style Inspiration to guide you. When
          you get to that section, you’ll come back to the paintings you flagged for it. Focus on the paintings at the
          top of your board.
        </p>
        <ol className="guide-list">
          {GUIDE_TOPICS.map((t) => (
            <li key={t.key}>
              <strong>{t.label}</strong>
              {t.optional ? ' (optional)' : ''}
            </li>
          ))}
        </ol>
        <button className="btn primary" onClick={() => setView({ kind: 'pick', i: 0, single: false })}>
          Start choosing
        </button>
      </section>
    )

  if (view.kind === 'pick') {
    const t = GUIDE_TOPICS[view.i]
    const ids = picked(t.key)
    const full = ids.length >= GUIDE_MAX
    const last = view.single || view.i === GUIDE_TOPICS.length - 1
    const canGo = t.optional || ids.length > 0
    const go = () => setView(last ? { kind: 'overview' } : { kind: 'pick', i: view.i + 1, single: false })
    return (
      <section>
        {!view.single && (
          <div className="eyebrow-sm">
            {view.i + 1} of {GUIDE_TOPICS.length} · {t.label}
          </div>
        )}
        <h1>{t.label} guide paintings</h1>
        <p className="intro">{t.prompt}</p>
        {sizeControl}
        <div className="well">
          <div className="masonry dense guide-grid" style={{ columnWidth: `${size}px` }}>
            {style.map((p) => {
              const on = ids.includes(p.id)
              return (
                <button
                  key={p.id}
                  className={`tile guide-tile ${on ? 'on' : ''} ${full && !on ? 'dim' : ''}`}
                  onClick={() => toggle(t.key, p.id)}
                  aria-pressed={on}
                >
                  <Thumb p={p} urls={urls} />
                  <span className="guide-check">{on ? '✓' : ''}</span>
                </button>
              )
            })}
          </div>
        </div>
        <div className="guide-dock">
          <div className="guide-dock-info">
            <span className={full ? 'guide-count full' : 'guide-count'}>
              {ids.length} picked{t.optional ? '' : ' · pick at least 1'}, up to {GUIDE_MAX}
            </span>
            <span className="save-status">{status}</span>
          </div>
          <div className="guide-nav">
            {!view.single && view.i > 0 && (
              <button className="btn" onClick={() => setView({ kind: 'pick', i: view.i - 1, single: false })}>
                ← Back
              </button>
            )}
            <button className="btn primary" onClick={go} disabled={!canGo}>
              {view.single ? 'Done' : last ? 'Finish' : t.optional && !ids.length ? 'Skip' : `Next: ${GUIDE_TOPICS[view.i + 1].label} →`}
            </button>
          </div>
        </div>
      </section>
    )
  }

  return <GuidesOverview style={style} urls={urls} picked={picked} onOpen={onOpen} edit={(i) => setView({ kind: 'pick', i, single: true })} />
}

function GuidesOverview({
  style,
  urls,
  picked,
  onOpen,
  edit,
}: {
  style: Painting[]
  urls: Record<string, string>
  picked: (key: string) => string[]
  onOpen: (p: Painting) => void
  edit: (i: number) => void
}) {
  const [filter, setFilter] = useState<string>('all')
  const [size, sizeControl] = useTileSize()
  const byId = new Map(style.map((p) => [p.id, p]))
  const tagsFor = (id: string) => GUIDE_TOPICS.filter((t) => picked(t.key).includes(id)).map((t) => t.label)
  const ids =
    filter === 'all'
      ? style.map((p) => p.id).filter((id) => tagsFor(id).length)
      : picked(filter)
  const items = ids.map((id) => byId.get(id)).filter(Boolean) as Painting[]
  const topicIdx = GUIDE_TOPICS.findIndex((t) => t.key === filter)

  return (
    <section>
      <h1>Your guide paintings</h1>
      <p className="intro">
        When you start a section of the Bootcamp, filter by it here to see the paintings you picked for it.
      </p>
      <div className="chips">
        <button className={`chip ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>
          All
        </button>
        {GUIDE_TOPICS.map((t) => (
          <button key={t.key} className={`chip ${filter === t.key ? 'on' : ''}`} onClick={() => setFilter(t.key)}>
            {t.label} <span className="chip-n">{picked(t.key).length}</span>
          </button>
        ))}
      </div>
      {topicIdx >= 0 && (
        <div className="guide-topic-bar">
          <span className="note-p">{GUIDE_TOPICS[topicIdx].prompt}</span>
          <button className="btn sm" onClick={() => edit(topicIdx)}>
            Change {GUIDE_TOPICS[topicIdx].label.toLowerCase()} picks
          </button>
        </div>
      )}
      {items.length ? (
        <>
        {sizeControl}
        <div className="well">
          <div className="masonry dense guide-grid" style={{ columnWidth: `${size}px` }}>
            {items.map((p) => (
              <button key={p.id} className="tile" onClick={() => onOpen(p)}>
                <Thumb p={p} urls={urls} />
                {filter === 'all' && <span className="guide-tags">{tagsFor(p.id).join(' · ')}</span>}
              </button>
            ))}
          </div>
        </div>
        </>
      ) : (
        <p className="empty">
          No guide paintings here yet.{' '}
          {topicIdx >= 0 ? (
            <button className="link" onClick={() => edit(topicIdx)}>
              Choose some
            </button>
          ) : (
            <button className="link" onClick={() => edit(0)}>
              Start choosing
            </button>
          )}
        </p>
      )}
    </section>
  )
}

// Read-only list for the shared (mentor) view
export function SharedGuides({ guides, style, urls }: { guides: Guides; style: Painting[]; urls: Record<string, string> }) {
  const byId = new Map(style.map((p) => [p.id, p]))
  return (
    <div className="shared-guides">
      {GUIDE_TOPICS.map((t) => {
        const items = (guides[t.key] || []).map((id) => byId.get(id)).filter(Boolean) as Painting[]
        return (
          <div key={t.key} className="gap-side">
            <h2>{t.label}</h2>
            {items.length ? (
              <div className="masonry dense guide-row" style={{ columnWidth: '120px' }}>
                {items.map((p) => (
                  <div key={p.id} className="tile">
                    <Thumb p={p} urls={urls} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="note-read">
                <em>None picked</em>
              </p>
            )}
          </div>
        )
      })}
    </div>
  )
}
