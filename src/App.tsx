import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import {
  APP_NAME, TAGLINE, GAP_GROUPS, GAP_PLAN, LEGACY_GAP, gapNote, saveNotes, configured, supabase, signUrls, addPainting, fetchImageByLink,
  isInstagram, looksLikeUrl, hostOf, BUCKET, isPinterestBoard, fetchPinterestBoard, parsePinsPayload, 
  type AddResult, type HashIndex,
  type Board, type Painting, type BoardPin,
  loadCid,
  saveCid,
} from './lib'
import { ArrangeGrid, RefGrid, StyleBoardView, type RefItem } from './Arrange'
import { bookmarkletHref } from './bookmarklet'
import { DuplicatesModal } from './Duplicates'
import { GuidesStep, SharedGuides } from './Guides'
import { MaterialsStep } from './Materials'
import { useMentee, useProjects, Locked, LockIcon, ProjectsStep, projectBoard, type ProjectsApi } from './Mentee'

const STEPS = [
  { key: 'taste', label: 'Taste Inspiration', short: 'Taste', mentee: false },
  { key: 'cut', label: 'Style Inspiration', short: 'Style', mentee: false },
  { key: 'arrange', label: 'Arrange', short: 'Arrange', mentee: false },
  { key: 'materials', label: 'Materials Decoder', short: 'Materials', mentee: false },
  { key: 'portfolio', label: 'Your Work', short: 'Your Work', mentee: true },
  { key: 'gap', label: 'Gap Map', short: 'Gap Map', mentee: true },
  { key: 'guides', label: 'Guide Paintings', short: 'Guides', mentee: true },
  { key: 'reference', label: 'Reference Test', short: 'Reference', mentee: true },
  { key: 'projects', label: 'Project Boards', short: 'Projects', mentee: true },
] as const

const LOCKED_COPY: Record<string, { title: string; what: string }> = {
  portfolio: {
    title: 'Your Work',
    what: 'Add your own paintings so you can put them beside your Style Inspiration and see exactly where your work and your goal differ.',
  },
  gap: {
    title: 'Gap Map',
    what: 'Put your Style Inspiration beside your own work. Describe what you see in your inspiration, then name how your work compares, from the light and subjects down to the brushwork.',
  },
  guides: {
    title: 'Guide Paintings',
    what: 'Pick paintings from your Style Inspiration to guide each section of the Bootcamp, from drawing and color to composition, then filter by section whenever you come back to them.',
  },
  reference: {
    title: 'Reference Test',
    what: 'Drop a reference photo or mockup into your Style Inspiration or a project board, and see whether it blends in before you spend hours painting it.',
  },
  projects: {
    title: 'Project Boards',
    what: 'Curate your Style Inspiration down to one series, show or painting, so you can plan that body of work with only the paintings that matter for it.',
  },
}
type StepKey = (typeof STEPS)[number]['key']

const LS = { step: 'sb_step' }

// Remembered for this visit, so it survives the sign-in step
function cameFromDecoder() {
  try {
    if (new URLSearchParams(location.search).get('step') === 'materials') sessionStorage.setItem('sb_via_decoder', '1')
    return sessionStorage.getItem('sb_via_decoder') === '1'
  } catch {
    return false
  }
}
cameFromDecoder()

export default function App() {
  const shareMatch = location.pathname.match(/^\/s\/([0-9a-f-]{36})\/?$/i)
  if (!configured) return <div className="center-msg">The app isn’t connected to Supabase yet.</div>
  if (shareMatch) return <SharedView token={shareMatch[1]} />
  return <Main />
}

// ======================================================================
// Main app
// ======================================================================

function Main() {
  const [session, setSession] = useState<Session | null>(null)
  const [paintings, setPaintings] = useState<Painting[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  // A link can open a step directly, e.g. ?step=materials (used by the Decoder's YouTube links)
  const [step, setStep] = useState<StepKey>(() => {
    const asked = new URLSearchParams(location.search).get('step')
    if (asked && STEPS.some((s) => s.key === asked)) return asked as StepKey
    const savedStep = localStorage.getItem(LS.step)
    return STEPS.some((s) => s.key === savedStep) ? (savedStep as StepKey) : 'taste'
  })
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null)
  const [toast, setToast] = useState('')
  const [open, setOpen] = useState<Painting | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [checked, setChecked] = useState(false)
  const [picker, setPicker] = useState<{ board: Board; link: string; pins?: BoardPin[]; name?: string } | null>(null)
  const [dupBoard, setDupBoard] = useState<Board | null>(null)
  const [awaitingImport, setAwaitingImport] = useState(() => location.pathname === '/import')
  const [isMentee, setIsMentee] = useMentee(session?.user?.id)
  const projectsApi = useProjects(Boolean(isMentee))

  const user = session?.user
  const email = user?.email || ''
  const firstName = cleanName(user?.user_metadata?.first_name || '')

  // ---- auth bootstrap
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setChecked(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  const loadPaintings = useCallback(async () => {
    const { data, error } = await supabase.from('paintings').select('*').order('created_at')
    if (error) {
      console.error('Load boards failed', error)
      setToast(`Couldn’t load your boards: ${error.message}`)
      setLoaded(true)
      return
    }
    setPaintings((data as Painting[]) || [])
    setLoaded(true)
  }, [])

  useEffect(() => {
    if (user?.id) loadPaintings()
  }, [user?.id, loadPaintings])

  // Save the first name typed on the sign-in screen to the painter's account
  useEffect(() => {
    if (!user?.id || firstName) return
    let pending = ''
    try {
      pending = cleanName(localStorage.getItem(PENDING_NAME_KEY) || '')
    } catch {}
    if (!pending) return
    supabase.auth.updateUser({ data: { first_name: pending } }).then(({ error }) => {
      if (!error) {
        try {
          localStorage.removeItem(PENDING_NAME_KEY)
        } catch {}
      }
    })
  }, [user?.id, firstName])

  // Add the painter to GHL once per device, once we have their first name
  // (the server side is safe to repeat)
  // Painters who arrive through a Materials Decoder link (?step=materials) also get the Decoder tags.
  useEffect(() => {
    if (!session || !user?.email || !firstName) return
    const viaDecoder = cameFromDecoder()
    const key = viaDecoder ? `sb_ghl_decoder_${user.id}` : `sb_ghl_name_${user.id}`
    try {
      if (localStorage.getItem(key)) return
    } catch {}
    fetch('/api/opt-in', {
      method: 'POST',
      headers: { authorization: `Bearer ${session.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ firstName, tool: viaDecoder ? 'decoder' : 'brushprint' }),
    })
      .then(async (r) => {
        if (r.ok) {
          try {
            localStorage.setItem(key, '1')
          } catch {}
          saveCid((await r.json().catch(() => ({})))?.contactId)
        }
      })
      .catch(() => {})
  }, [session, user?.id, user?.email, firstName])

  // Painters who opted in on an earlier visit: look up their GHL contact ID,
  // so links to the VSL page carry ?cid= for watch tracking
  useEffect(() => {
    if (session?.access_token) loadCid(session.access_token)
  }, [session?.access_token])

  // ---- signed urls for thumbs + full images
  useEffect(() => {
    const paths = paintings.flatMap((p) => [p.thumb_path, p.path]).filter((p) => !urls[p])
    if (!paths.length) return
    signUrls(paths).then((m) => setUrls((u) => ({ ...u, ...m })))
  }, [paintings]) // eslint-disable-line react-hooks/exhaustive-deps

  // Image links last 7 days (reused for 6). Check them every hour and whenever the tab comes back,
  // so a tab left open (or a laptop that slept) doesn't end up with broken images.
  const latestPaintings = useRef(paintings)
  latestPaintings.current = paintings
  useEffect(() => {
    const refresh = () => {
      const paths = latestPaintings.current.flatMap((p) => [p.thumb_path, p.path])
      if (paths.length) signUrls(paths).then((m) => setUrls((u) => ({ ...u, ...m })))
    }
    const onVisible = () => document.visibilityState === 'visible' && refresh()
    const t = window.setInterval(refresh, 60 * 60 * 1000)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  useEffect(() => {
    localStorage.setItem(LS.step, step)
    window.scrollTo({ top: 0 })
  }, [step])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 9000)
    return () => clearTimeout(t)
  }, [toast])

  const taste = useMemo(() => paintings.filter((p) => p.board === 'taste'), [paintings])
  const portfolio = useMemo(() => paintings.filter((p) => p.board === 'portfolio'), [paintings])
  const style = useMemo(
    () => taste.filter((p) => p.style_status === 'keep').sort((a, b) => (a.style_order ?? 0) - (b.style_order ?? 0)),
    [taste],
  )

  // ---- adding images
  const paintingsRef = useRef<Painting[]>([])
  useEffect(() => {
    paintingsRef.current = paintings
  }, [paintings])

  const makeIndex = (): HashIndex =>
    paintingsRef.current
      .filter((p) => p.phash)
      .map((p) => ({ id: p.id, board: p.board, hash: p.phash!, area: (p.width || 0) * (p.height || 0) }))

  const applyResult = (r: AddResult) => {
    if (r.kind === 'added') setPaintings((ps) => [...ps, r.painting])
    if (r.kind === 'replaced') {
      setPaintings((ps) => ps.map((p) => (p.id === r.painting.id ? r.painting : p)))
      setUrls((u) => {
        const n = { ...u }
        delete n[r.painting.path]
        delete n[r.painting.thumb_path]
        return n
      })
    }
  }

  const summary = (total: number, failed: number, dups: number, sharper: number, verb: string) => {
    const parts: string[] = []
    const ok = total - failed - dups
    if (ok > 0 || (!failed && !dups)) parts.push(`${verb} ${ok} painting${ok === 1 ? '' : 's'}.`)
    if (sharper) parts.push(`${sharper} swapped in for a lower-quality copy you already had.`)
    if (dups) parts.push(`Skipped ${dups} you already had.`)
    if (failed) parts.push(`${failed} didn’t come through. Try again.`)
    return parts.join(' ')
  }

  const addFiles = useCallback(
    async (board: Board, files: Blob[], source?: string | null) => {
      if (!user) return
      const imgs = files.filter((f) => !f.type || f.type.startsWith('image/'))
      if (!imgs.length) {
        setToast('Those files aren’t images.')
        return
      }
      setBusy({ done: 0, total: imgs.length })
      const index = makeIndex()
      let failed = 0
      let dups = 0
      let sharper = 0
      for (let i = 0; i < imgs.length; i++) {
        try {
          const r = await addPainting(user.id, board, imgs[i], source, index)
          if (r.kind === 'duplicate') dups++
          if (r.kind === 'replaced') sharper++
          applyResult(r)
        } catch (e) {
          console.error(e)
          failed++
        }
        setBusy({ done: i + 1, total: imgs.length })
      }
      setBusy(null)
      if (failed || dups || sharper || imgs.length > 1) setToast(summary(imgs.length, failed, dups, sharper, 'Added'))
    },
    [user],
  )

  const addLink = useCallback(
    async (board: Board, link: string) => {
      setBusy({ done: 0, total: 1 })
      try {
        const blob = await fetchImageByLink(link)
        setBusy(null)
        await addFiles(board, [blob], link)
        return true
      } catch (e: any) {
        setBusy(null)
        return e?.message || 'Couldn’t get that image.'
      }
    },
    [addFiles],
  )

  const importPins = useCallback(
    async (board: Board, pins: BoardPin[]) => {
      if (!user || !pins.length) return
      let done = 0
      let failed = 0
      let dups = 0
      let sharper = 0
      setBusy({ done: 0, total: pins.length })
      const index = makeIndex()
      const queue = [...pins]
      const worker = async () => {
        for (;;) {
          const pin = queue.shift()
          if (!pin) return
          try {
            const blob = await fetchImageByLink(pin.image)
            const r = await addPainting(user.id, board, blob, pin.pinUrl, index)
            if (r.kind === 'duplicate') dups++
            if (r.kind === 'replaced') sharper++
            applyResult(r)
          } catch (e) {
            console.error(e)
            failed++
          }
          done++
          setBusy({ done, total: pins.length })
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      setBusy(null)
      setToast(summary(pins.length, failed, dups, sharper, 'Imported'))
    },
    [user],
  )

  // ---- receive pins from the Send to BrushPrint bookmark (opened at /import)
  useEffect(() => {
    if (!awaitingImport || !user) return
    let got = false
    const accept = (data: any) => {
      const parsed = parsePinsPayload(data)
      if (!parsed || got) return
      got = true
      setAwaitingImport(false)
      history.replaceState(null, '', '/')
      setStep('taste')
      setPicker({ board: 'taste', link: '', pins: parsed.pins, name: parsed.board })
    }
    const onMsg = (e: MessageEvent) => {
      if (!/^https:\/\/([a-z0-9-]+\.)*pinterest\.[a-z.]+$/i.test(e.origin)) return
      accept(e.data)
    }
    const onPaste = (e: ClipboardEvent) => {
      try {
        accept(JSON.parse(e.clipboardData?.getData('text') || ''))
      } catch {}
    }
    window.addEventListener('message', onMsg)
    document.addEventListener('paste', onPaste)
    let tries = 0
    const ping = setInterval(() => {
      if (got || tries++ > 20) return clearInterval(ping)
      try {
        window.opener?.postMessage({ type: 'bp-ready' }, '*')
      } catch {}
    }, 700)
    return () => {
      clearInterval(ping)
      window.removeEventListener('message', onMsg)
      document.removeEventListener('paste', onPaste)
    }
  }, [awaitingImport, user])

  // ---- updating
  const updatePainting = useCallback(async (id: string, patch: Partial<Painting>) => {
    setPaintings((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)))
    const { error } = await supabase.from('paintings').update(patch).eq('id', id)
    if (error) setToast('That change didn’t save. Check your connection.')
  }, [])

  // Save a new Arrange order in ONE request (not one request per painting)
  const setStyleOrders = useCallback(async (updates: { id: string; order: number }[]) => {
    if (!updates.length) return
    const byId = new Map(updates.map((u) => [u.id, u.order]))
    setPaintings((ps) => ps.map((p) => (byId.has(p.id) ? { ...p, style_order: byId.get(p.id)! } : p)))
    const { error } = await supabase.rpc('set_style_orders', { updates })
    if (error) setToast('That change didn’t save. Check your connection.')
  }, [])

  const deletePainting = useCallback(async (p: Painting) => {
    setPaintings((ps) => ps.filter((x) => x.id !== p.id))
    await supabase.storage.from(BUCKET).remove([p.path, p.thumb_path])
    await supabase.from('paintings').delete().eq('id', p.id)
  }, [])

  const goTo = (s: StepKey) => setStep(s)

  const stepIdx = STEPS.findIndex((s) => s.key === step)
  const next = STEPS[stepIdx + 1]

  if (!checked) return <div className="center-msg">Loading…</div>
  if (!session) return <SignIn />
  if (!firstName && !hasPendingName()) return <NamePrompt />

  return (
    <div className="app">
      <header className="top">
        <div className="brand">{APP_NAME}</div>
        <nav className="steps">
          {STEPS.map((s, i) => {
            const locked = s.mentee && !isMentee
            return (
              <button
                key={s.key}
                className={`step-tab ${s.key === step ? 'on' : ''} ${locked ? 'locked-tab' : ''}`}
                onClick={() => goTo(s.key)}
                title={locked ? `${s.label} (mentee tool)` : s.label}
              >
                <span className="num">{i + 1}</span>
                <span className="lbl lbl-full">{s.label}</span>
                <span className="lbl lbl-short">{s.short}</span>
                {locked && <LockIcon />}
              </button>
            )
          })}
        </nav>
        <div className="top-actions">
          <button className="btn ghost sm" onClick={() => setShareOpen(true)}>
            Share
          </button>
          <AccountMenu email={email} />
        </div>
      </header>

      <main className="content">
        {loaded && (isMentee || !STEPS[stepIdx]?.mentee) && (
          <div className="eyebrow">
            Step {stepIdx + 1} of {STEPS.length} · {STEPS[stepIdx]?.label}
          </div>
        )}
        {!loaded ? (
          <div className="center-msg">Loading your boards…</div>
        ) : STEPS[stepIdx]?.mentee && isMentee === false ? (
          <Locked
            title={LOCKED_COPY[step].title}
            what={LOCKED_COPY[step].what}
            onUnlocked={() => {
              setIsMentee(true)
              setToast('Mentee tools unlocked.')
            }}
          />
        ) : STEPS[stepIdx]?.mentee && isMentee === null ? (
          <div className="center-msg">Loading your boards…</div>
        ) : step === 'taste' ? (
          <BoardStep
            title="Gather the art you love"
            intro="Add every painting that pulls at you: your favorite painters, new finds, anything that captures what you’re going for. Don’t edit yet. You’ll narrow it down later."
            board="taste"
            items={taste}
            urls={urls}
            onFiles={addFiles}
            onLink={addLink}
            onPinterest={(link) => setPicker({ board: 'taste', link })}
            onFindDuplicates={() => setDupBoard('taste')}
            onOpen={setOpen}
            busy={busy}
            emptyHint="Start here: add a painting you wish you’d made. Upload it, drag it in, or paste a link to an Instagram post or an artist’s website."
          />
        ) : step === 'portfolio' ? (
          <BoardStep
            title="Add your own paintings"
            intro="Add the paintings you’ve made that best show where you are now. Pick the ones you’d hang in a show, plus a few recent ones."
            board="portfolio"
            items={portfolio}
            urls={urls}
            onFiles={addFiles}
            onLink={addLink}
            onPinterest={(link) => setPicker({ board: 'portfolio', link })}
            onFindDuplicates={() => setDupBoard('portfolio')}
            onOpen={setOpen}
            busy={busy}
            emptyHint="No paintings yet. Add a few of yours above."
          />
        ) : step === 'cut' ? (
          <CutStep taste={taste} urls={urls} update={updatePainting} goTaste={() => setStep('taste')} />
        ) : step === 'arrange' ? (
          <ArrangeStep style={style} urls={urls} update={updatePainting} setOrders={setStyleOrders} onOpen={setOpen} goCut={() => setStep('cut')} />
        ) : step === 'materials' ? (
          <MaterialsStep style={style} taste={taste} userId={user!.id} isMentee={isMentee === true} />
        ) : step === 'gap' ? (
          <GapMapStep portfolio={portfolio} style={style} urls={urls} userId={user!.id} onOpen={setOpen} />
        ) : step === 'guides' ? (
          <GuidesStep style={style} urls={urls} userId={user!.id} onOpen={setOpen} goCut={() => setStep('cut')} />
        ) : step === 'projects' ? (
          <ProjectsStep
            api={projectsApi}
            style={style}
            urls={urls}
            onOpen={setOpen}
            goTaste={() => setStep('taste')}
            goCut={() => setStep('cut')}
          />
        ) : (
          <ReferenceStep style={style} urls={urls} goCut={() => setStep('cut')} projects={projectsApi} />
        )}

        {next && loaded && !(STEPS[stepIdx]?.mentee && !isMentee) && step !== 'projects' && step !== 'guides' && (
          <div className="next-row">
            <button className="btn primary" onClick={() => goTo(next.key)}>
              Next: {next.label} →
            </button>
          </div>
        )}
      </main>

      {busy && (
        <div className="progress">
          Adding {Math.min(busy.done + 1, busy.total)} of {busy.total}…
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}

      {open && (
        <DetailModal
          p={open}
          url={urls[open.path] || urls[open.thumb_path]}
          onClose={() => setOpen(null)}
          onSave={(patch) => {
            updatePainting(open.id, patch)
            setOpen({ ...open, ...patch })
          }}
          onDelete={() => {
            deletePainting(open)
            setOpen(null)
          }}
        />
      )}

      {picker && (
        <PinterestPicker
          initialLink={picker.link}
          initialPins={picker.pins}
          boardName={picker.name}
          canPortfolio={Boolean(isMentee)}
          defaultBoard={picker.board}
          onClose={() => setPicker(null)}
          onImport={(pins, b) => {
            setPicker(null)
            if (b !== step) setStep(b === 'portfolio' ? 'portfolio' : 'taste')
            importPins(b, pins)
          }}
        />
      )}

      {awaitingImport && loaded && (
        <WaitingForPins
          onCancel={() => {
            setAwaitingImport(false)
            history.replaceState(null, '', '/')
          }}
        />
      )}

      {dupBoard && (
        <DuplicatesModal
          items={paintings.filter((p) => p.board === dupBoard)}
          urls={urls}
          onClose={() => setDupBoard(null)}
          onUpdate={updatePainting}
          onDelete={deletePainting}
        />
      )}

      {shareOpen && user && <ShareModal userId={user.id} onClose={() => setShareOpen(false)} />}
    </div>
  )
}

function AccountMenu({ email }: { email: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="acct">
      <button className="btn ghost sm" onClick={() => setOpen(!open)} title={email}>
        {email ? email.split('@')[0] : 'Account'} ▾
      </button>
      {open && (
        <div className="acct-menu">
          <div className="acct-email">{email}</div>
          <button
            className="btn ghost sm"
            onClick={async () => {
              await supabase.auth.signOut()
              location.reload()
            }}
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  )
}

// ======================================================================
// Steps 1 & 2: boards with adding
// ======================================================================

function BoardStep(props: {
  title: string
  intro: string
  board: Board
  items: Painting[]
  urls: Record<string, string>
  onFiles: (b: Board, f: Blob[], src?: string | null) => Promise<void>
  onLink: (b: Board, link: string) => Promise<true | string>
  onPinterest: (link: string) => void
  onFindDuplicates: () => void
  onOpen: (p: Painting) => void
  busy: unknown
  emptyHint: string
}) {
  const { board, items, urls, onFiles, onLink, onOpen } = props
  return (
    <section>
      <h1>{props.title}</h1>
      <p className="intro">{props.intro}</p>
      <AddPanel board={board} onFiles={onFiles} onLink={onLink} onPinterest={props.onPinterest} />
      <div className="count-row">
        <div className="count">
          {items.length} painting{items.length === 1 ? '' : 's'}
        </div>
        {items.length > 1 && (
          <button className="btn sm" onClick={props.onFindDuplicates}>
            Find duplicates
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="empty">{props.emptyHint}</p>
      ) : (
        <Masonry items={items} urls={urls} onOpen={onOpen} />
      )}
    </section>
  )
}

export function Masonry({ items, urls, onOpen }: { items: Painting[]; urls: Record<string, string>; onOpen?: (p: Painting) => void }) {
  return (
    <div className="well">
      <div className="masonry">
        {items.map((p) => (
          <button key={p.id} className="tile" onClick={() => onOpen?.(p)} disabled={!onOpen}>
            <Thumb p={p} urls={urls} />
            {(p.artist || p.source_url) && <span className="tile-cap">{p.artist || hostOf(p.source_url)}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Thumb({ p, urls, full }: { p: Painting; urls: Record<string, string>; full?: boolean }) {
  const src = full ? urls[p.path] || urls[p.thumb_path] : urls[p.thumb_path]
  const ratio = p.width && p.height ? `${p.width} / ${p.height}` : '4 / 5'
  return src ? (
    <img src={src} alt={p.artist || 'Painting'} style={{ aspectRatio: ratio }} draggable={false} />
  ) : (
    <div className="ph" style={{ aspectRatio: ratio }} />
  )
}

function AddPanel({
  board,
  onFiles,
  onLink,
  onPinterest,
}: {
  board: Board
  onFiles: (b: Board, f: Blob[], src?: string | null) => Promise<void>
  onLink: (b: Board, link: string) => Promise<true | string>
  onPinterest: (link: string) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const shotRef = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  const [link, setLink] = useState('')
  const [linkErr, setLinkErr] = useState('')
  const [pendingSource, setPendingSource] = useState<string | null>(null)
  const [working, setWorking] = useState(false)

  const tryLink = async (l: string) => {
    l = l.trim()
    if (!looksLikeUrl(l)) {
      setLinkErr('Paste a full link, starting with https://')
      return
    }
    if (isPinterestBoard(l)) {
      setLink('')
      setLinkErr('')
      onPinterest(l)
      return
    }
    setWorking(true)
    setLinkErr('')
    const r = await onLink(board, l)
    setWorking(false)
    if (r === true) {
      setLink('')
      setPendingSource(null)
    } else {
      setPendingSource(l)
      setLinkErr(
        isInstagram(l)
          ? 'Instagram didn’t share that image with us. Take a screenshot of the post and add it below. We’ll keep the link with it.'
          : `${r} You can save or screenshot the image and add it below. We’ll keep the link with it.`,
      )
    }
  }

  // Paste anywhere on the page
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      const files = Array.from(e.clipboardData?.files || [])
      if (files.length) {
        e.preventDefault()
        onFiles(board, files, pendingSource)
        setPendingSource(null)
        setLinkErr('')
        return
      }
      const text = e.clipboardData?.getData('text') || ''
      if (looksLikeUrl(text)) {
        e.preventDefault()
        setLink(text)
        tryLink(text)
      }
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  })

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDrag(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length) {
      onFiles(board, files, pendingSource)
      setPendingSource(null)
      setLinkErr('')
      return
    }
    // Dragged from another browser tab: look for the image address
    const html = e.dataTransfer.getData('text/html')
    const imgSrc = html.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1]
    const uri = e.dataTransfer.getData('text/uri-list').split('\n').find((x) => x && !x.startsWith('#'))
    const target = imgSrc && looksLikeUrl(imgSrc) ? imgSrc : uri
    if (target) tryLink(target)
  }

  return (
    <div
      className={`addpanel ${drag ? 'drag' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={onDrop}
    >
      <div className="add-main">
        <button className="btn primary" onClick={() => fileRef.current?.click()}>
          Upload images
        </button>
        <button className="btn" onClick={() => onPinterest('')}>
          Import from a Pinterest board
        </button>
        <span className="or">or drag images here from your computer or another browser tab, or paste a copied image</span>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            onFiles(board, Array.from(e.target.files || []))
            e.target.value = ''
          }}
        />
      </div>
      <form
        className="add-link"
        onSubmit={(e) => {
          e.preventDefault()
          tryLink(link)
        }}
      >
        <input
          type="url"
          inputMode="url"
          placeholder="Or paste a link: Instagram post, artist website, image address"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <button className="btn" disabled={working || !link}>
          {working ? 'Getting…' : 'Add'}
        </button>
      </form>
      {linkErr && (
        <div className="link-err">
          <p>{linkErr}</p>
          {pendingSource && (
            <>
              <button className="btn sm" onClick={() => shotRef.current?.click()}>
                Add screenshot for this link
              </button>
              <input
                ref={shotRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  onFiles(board, Array.from(e.target.files || []), pendingSource)
                  e.target.value = ''
                  setPendingSource(null)
                  setLinkErr('')
                  setLink('')
                }}
              />
              <button
                className="btn ghost sm"
                onClick={() => {
                  setPendingSource(null)
                  setLinkErr('')
                }}
              >
                Cancel
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ======================================================================
// Step 3: the 10/10 cut
// ======================================================================

function CutStep({
  taste,
  urls,
  update,
  goTaste,
}: {
  taste: Painting[]
  urls: Record<string, string>
  update: (id: string, patch: Partial<Painting>) => void
  goTaste: () => void
}) {
  const pending = taste.filter((p) => !p.style_status)
  const [history, setHistory] = useState<string[]>([])
  const [reviewing, setReviewing] = useState(false)
  const current = pending[0]
  const maxOrder = Math.max(0, ...taste.map((p) => p.style_order ?? 0))

  const decide = useCallback(
    (keep: boolean) => {
      if (!current) return
      update(current.id, keep ? { style_status: 'keep', style_order: maxOrder + 1 } : { style_status: 'skip' })
      setHistory((h) => [...h, current.id])
    },
    [current, maxOrder, update],
  )

  const undo = () => {
    const last = history[history.length - 1]
    if (!last) return
    update(last, { style_status: null, style_order: null })
    setHistory((h) => h.slice(0, -1))
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (reviewing) return
      if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'k') decide(true)
      if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 's') decide(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [decide, reviewing])

  if (!taste.length)
    return (
      <section>
        <h1>Curate your Style Inspiration</h1>
        <p className="intro">Add paintings to your Taste Inspiration board first. Then come back to narrow them down.</p>
        <button className="btn" onClick={goTaste}>
          Go to Taste Inspiration
        </button>
      </section>
    )

  const kept = taste.filter((p) => p.style_status === 'keep').length
  const decided = taste.length - pending.length

  if (!current || reviewing)
    return (
      <section>
        <h1>Curate your Style Inspiration</h1>
        <p className="intro">
          {kept} of {taste.length} paintings made your Style Inspiration board. Tap any painting to switch it between
          kept and skipped.
        </p>
        <div className="well"><div className="masonry">
          {taste.map((p) => (
            <button
              key={p.id}
              className={`tile pick ${p.style_status === 'keep' ? 'kept' : 'skipped'}`}
              onClick={() =>
                update(
                  p.id,
                  p.style_status === 'keep'
                    ? { style_status: 'skip' }
                    : { style_status: 'keep', style_order: maxOrder + 1 },
                )
              }
            >
              <Thumb p={p} urls={urls} />
              <span className="badge">{p.style_status === 'keep' ? 'Kept' : 'Skipped'}</span>
            </button>
          ))}
        </div></div>
        {reviewing && pending.length > 0 && (
          <button className="btn" onClick={() => setReviewing(false)}>
            Back to sorting
          </button>
        )}
      </section>
    )

  return (
    <section className="cut">
      <h1>Curate your Style Inspiration</h1>
      <p className="intro">
        Go through your Taste Inspiration board one painting at a time. Keep only the 10 out of 10s: the paintings
        with just about everything you want in your own work.
      </p>
      <div className="cut-card">
        <div className="cut-img">
          <Thumb p={current} urls={urls} full />
        </div>
        <div className="cut-side">
          <div className="cut-progress">
            {decided + 1} of {taste.length}
          </div>
          <h2>Is this a 10 out of 10?</h2>
          <p>Is this a painting you couldn’t live without making?</p>
          <div className="medium-check">
            <strong>Check the medium.</strong> If you paint in oil, skip watercolors, pastels, drawings, digital work
            and photographs, even ones you love. They can stay on your Taste Inspiration board.
          </div>
          {current.source_url && (
            <a className="src" href={current.source_url} target="_blank" rel="noreferrer">
              View original on {hostOf(current.source_url)} ↗
            </a>
          )}
          <div className="cut-btns">
            <button className="btn big" onClick={() => decide(false)}>
              Skip
            </button>
            <button className="btn primary big" onClick={() => decide(true)}>
              Keep
            </button>
          </div>
          <div className="cut-minor">
            <button className="link" onClick={undo} disabled={!history.length}>
              Undo
            </button>
            <button className="link" onClick={() => setReviewing(true)}>
              See all
            </button>
          </div>
          <p className="kbd-hint">Keys: ← skip, → keep</p>
        </div>
      </div>
    </section>
  )
}

// ======================================================================
// Step 4: arrange
// ======================================================================

function ArrangeStep({
  style,
  urls,
  update,
  setOrders,
  onOpen,
  goCut,
}: {
  style: Painting[]
  urls: Record<string, string>
  update: (id: string, patch: Partial<Painting>) => void
  setOrders: (updates: { id: string; order: number }[]) => void
  onOpen: (p: Painting) => void
  goCut: () => void
}) {
  if (!style.length)
    return (
      <section>
        <h1>Arrange your Style Inspiration</h1>
        <p className="intro">Your Style Inspiration board is empty. Curate your 10 out of 10s first.</p>
        <button className="btn" onClick={goCut}>
          Go to Style Inspiration
        </button>
      </section>
    )
  return <ArrangeBody style={style} urls={urls} update={update} setOrders={setOrders} onOpen={onOpen} />
}

function ArrangeBody({
  style,
  urls,
  update,
  setOrders,
  onOpen,
}: {
  style: Painting[]
  urls: Record<string, string>
  update: (id: string, patch: Partial<Painting>) => void
  setOrders: (updates: { id: string; order: number }[]) => void
  onOpen: (p: Painting) => void
}) {
  const [mode, setMode] = useState<'edit' | 'view'>(() => {
    try {
      return localStorage.getItem('sb_arrange_mode') === 'view' ? 'view' : 'edit'
    } catch {
      return 'edit'
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('sb_arrange_mode', mode)
    } catch {}
  }, [mode])
  const toggle = (
    <div className="mode-toggle" role="tablist" aria-label="Arrange or view">
      <button role="tab" aria-selected={mode === 'edit'} className={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')}>
        Rearrange
      </button>
      <button role="tab" aria-selected={mode === 'view'} className={mode === 'view' ? 'on' : ''} onClick={() => setMode('view')}>
        View board
      </button>
    </div>
  )
  if (mode === 'view')
    return (
      <section>
        <div className="arrange-head">
          <h1>Your Style Inspiration</h1>
          {toggle}
        </div>
        <StyleBoardView items={style} urls={urls} onOpen={onOpen} />
      </section>
    )
  return (
    <section>
      <div className="arrange-head">
        <h1>Arrange your Style Inspiration</h1>
        {toggle}
      </div>
      <ol className="arrange-steps">
        <li>Drag similar paintings next to each other, so they form groups.</li>
        <li>Move the groups you’re most drawn to toward the top.</li>
        <li>Move the groups you’re least motivated to pursue right now toward the bottom.</li>
      </ol>
      <p className="intro tip">
        Tip: click paintings to select several at once (hold Shift to select a whole run), then move them to the top,
        middle or bottom. Drag single paintings to fine-tune. Double-click to see one up close.
      </p>
      <div className="well">
      <ArrangeGrid
        items={style}
        urls={urls}
        onSetOrders={setOrders}
        onRemove={(p) => update(p.id, { style_status: 'skip' })}
        onOpen={onOpen}
      />
      </div>
    </section>
  )
}

// ======================================================================
// Board pair (Gap Map)
// ======================================================================

function BoardPair({
  portfolio,
  style,
  urls,
  onOpen,
}: {
  portfolio: Painting[]
  style: Painting[]
  urls: Record<string, string>
  onOpen: (p: Painting) => void
}) {
  // thumbnail width in px; smaller = more of each board visible at once
  const [size, setSize] = useState<number>(() => {
    const v = Number(localStorage.getItem('sb_pair_size'))
    return v >= 60 && v <= 260 ? v : 100
  })
  useEffect(() => {
    try {
      localStorage.setItem('sb_pair_size', String(size))
    } catch {}
  }, [size])
  return (
    <div className="pair">
      <label className="size-control">
        <span>Smaller</span>
        <input type="range" min={60} max={260} step={10} value={size} onChange={(e) => setSize(Number(e.target.value))} />
        <span>Bigger</span>
      </label>
      <div className="compare-cols">
        {[
          { label: 'Style Inspiration, in your order', items: style },
          { label: 'Your Work', items: portfolio },
        ].map((col) => (
          <div key={col.label}>
            <div className="col-label">
              {col.label} <span className="col-count">{col.items.length}</span>
            </div>
            <div className="well scroll tall">
              <div className="masonry dense" style={{ columnWidth: `${size}px` }}>
                {col.items.map((p) => (
                  <button key={p.id} className="tile" onClick={() => onOpen(p)}>
                    <Thumb p={p} urls={urls} />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function GapMapStep({
  portfolio,
  style,
  urls,
  userId,
  onOpen,
}: {
  portfolio: Painting[]
  style: Painting[]
  urls: Record<string, string>
  userId: string
  onOpen: (p: Painting) => void
}) {
  return (
    <section>
      <h1>Map your gap</h1>
      <p className="intro">
        For each area, first describe what you see in your Style Inspiration on the left. Then compare your own work on
        the right. Use practical descriptions, with no judgment words: “my darks are lighter than theirs” helps; “mine
        look worse” doesn’t. Notice where you already overlap, too.
      </p>
      {portfolio.length > 0 && style.length > 0 ? (
        <BoardPair portfolio={portfolio} style={style} urls={urls} onOpen={onOpen} />
      ) : (
        <p className="notice">
          {!style.length ? 'Curate your Style Inspiration first. ' : ''}
          {!portfolio.length ? 'Add your own paintings in Your Work. ' : ''}
          Then your two boards show up here, side by side.
        </p>
      )}
      <Notes userId={userId} />
    </section>
  )
}

function ReferenceStep({
  style: fullStyle,
  urls,
  goCut,
  projects,
}: {
  style: Painting[]
  urls: Record<string, string>
  goCut: () => void
  projects: ProjectsApi
}) {
  const [boardId, setBoardId] = useState<string>('style')
  const style = useMemo(
    () => (boardId === 'style' ? fullStyle : projectBoard(fullStyle, projects.picks, boardId)),
    [boardId, fullStyle, projects.picks],
  )
  const [refs, setRefs] = useState<RefItem[]>([])
  const [order, setOrder] = useState<string[]>(() => style.map((p) => p.id))
  const [reveal, setReveal] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // keep new or removed style paintings in sync, without losing placed references
    setOrder((o) => {
      const ids = new Set(style.map((p) => p.id))
      const kept = o.filter((id) => ids.has(id) || id.startsWith('ref-'))
      const missing = style.map((p) => p.id).filter((id) => !kept.includes(id))
      return [...kept, ...missing]
    })
  }, [style])

  useEffect(() => () => refs.forEach((r) => URL.revokeObjectURL(r.src)), []) // eslint-disable-line

  const addRefs = async (files: File[]) => {
    for (const f of files.filter((f) => f.type.startsWith('image/'))) {
      const src = URL.createObjectURL(f)
      const img = new Image()
      img.src = src
      await img.decode().catch(() => {})
      const r: RefItem = { id: `ref-${crypto.randomUUID()}`, src, w: img.naturalWidth || 4, h: img.naturalHeight || 5 }
      setRefs((rs) => [...rs, r])
      setOrder((o) => {
        const at = Math.floor(Math.random() * (o.length + 1))
        return [...o.slice(0, at), r.id, ...o.slice(at)]
      })
    }
  }

  const shuffleRefs = () =>
    setOrder((o) => {
      let rest = o.filter((id) => !id.startsWith('ref-'))
      refs.forEach((r) => {
        const at = Math.floor(Math.random() * (rest.length + 1))
        rest = [...rest.slice(0, at), r.id, ...rest.slice(at)]
      })
      return rest
    })

  const removeRef = (id: string) => {
    const r = refs.find((x) => x.id === id)
    if (r) URL.revokeObjectURL(r.src)
    setRefs((rs) => rs.filter((x) => x.id !== id))
    setOrder((o) => o.filter((x) => x !== id))
  }

  if (!fullStyle.length)
    return (
      <section>
        <h1>Test a reference against your Style Inspiration</h1>
        <p className="intro">Curate your Style Inspiration first, then come back to test a reference.</p>
        <button className="btn" onClick={goCut}>
          Go to Style Inspiration
        </button>
      </section>
    )

  const byId = new Map(style.map((p) => [p.id, p]))
  const items = order
    .map((id) => {
      const r = refs.find((x) => x.id === id)
      if (r) return { id, src: r.src, ratio: r.w / r.h, isRef: true }
      const p = byId.get(id)
      if (!p) return null
      return { id, src: urls[p.thumb_path], ratio: p.width && p.height ? p.width / p.height : 0.8, isRef: false }
    })
    .filter(Boolean) as { id: string; src?: string; ratio: number; isRef: boolean }[]

  return (
    <section>
      <h1>Test a reference against your Style Inspiration</h1>
      <p className="intro">
        Add a reference photo or a mockup. We’ll drop it somewhere in your Style Inspiration board. Drag it to the spot
        where it fits best, then scroll the board. If you can scroll past it without noticing it, it belongs. Nothing
        here is saved.
      </p>
      {projects.projects.length > 0 && (
        <label className="board-select">
          Test against
          <select value={boardId} onChange={(e) => setBoardId(e.target.value)}>
            <option value="style">Style Inspiration</option>
            {projects.projects.map((p) => (
              <option key={p.id} value={p.id}>
                Project: {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="ref-bar">
        <button className="btn primary" onClick={() => fileRef.current?.click()}>
          Add a reference or mockup
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            addRefs(Array.from(e.target.files || []))
            e.target.value = ''
          }}
        />
        {refs.length > 0 && (
          <>
            <button className="btn" onClick={shuffleRefs}>
              Hide it somewhere new
            </button>
            <button className="btn" onClick={() => setReveal(!reveal)}>
              {reveal ? 'Hide which one it is' : 'Show which one it is'}
            </button>
          </>
        )}
      </div>
      <div className="well">
        <RefGrid items={items} reveal={reveal} onReorder={setOrder} onRemove={removeRef} />
      </div>
    </section>
  )
}

function Notes({ userId }: { userId: string }) {
  const [notes, setNotes] = useState<Record<string, any>>({})
  const [status, setStatus] = useState('')
  const timer = useRef<number>()
  const pending = useRef<Record<string, string>>({})
  useEffect(() => {
    supabase
      .from('profiles')
      .select('notes')
      .eq('id', userId)
      .single()
      .then(({ data }) => data && setNotes(data.notes || {}))
  }, [userId])
  const change = (k: string, v: string) => {
    setNotes((n) => ({ ...n, [k]: v }))
    pending.current[k] = v
    setStatus('Saving…')
    clearTimeout(timer.current)
    timer.current = window.setTimeout(async () => {
      const patch = pending.current
      pending.current = {}
      const error = await saveNotes(userId, patch)
      setStatus(error ? 'Didn’t save. Check your connection.' : 'Saved')
    }, 800)
  }
  const legacy = LEGACY_GAP.filter((l) => typeof notes[l.key] === 'string' && notes[l.key].trim())
  return (
    <div className="notes wide">
      {GAP_GROUPS.map((g) => (
        <div key={g.group} className="gap-side">
          <h2>{g.group}</h2>
          <p className="note-p group-hint">{g.hint}</p>
          {g.items.map((c) => (
            <div key={c.key} className="note">
              <span className="note-h">{c.label}</span>
              <div className="note-pair">
                <label>
                  <span className="note-sub">In your Style Inspiration</span>
                  <span className="note-p">{c.see}</span>
                  <textarea rows={3} value={gapNote(notes, c.key, 'see')} onChange={(e) => change(`${c.key}_see`, e.target.value)} />
                </label>
                <label>
                  <span className="note-sub">In your work</span>
                  <span className="note-p">{c.gap}</span>
                  <textarea rows={3} value={gapNote(notes, c.key, 'gap')} onChange={(e) => change(`${c.key}_gap`, e.target.value)} />
                </label>
              </div>
            </div>
          ))}
        </div>
      ))}
      <div className="gap-side">
        <label className="note">
          <span className="note-h">{GAP_PLAN.label}</span>
          <span className="note-p">{GAP_PLAN.prompt}</span>
          <textarea rows={4} value={notes[GAP_PLAN.key] || ''} onChange={(e) => change(GAP_PLAN.key, e.target.value)} />
        </label>
      </div>
      {legacy.length > 0 && (
        <div className="gap-side">
          <h2>Your earlier notes</h2>
          {legacy.map((l) => (
            <div key={l.key} className="note">
              <span className="note-h">{l.label}</span>
              <p className="note-read">{notes[l.key]}</p>
            </div>
          ))}
        </div>
      )}
      <div className="save-status">{status}</div>
    </div>
  )
}

// ======================================================================
// Modals
// ======================================================================

function Modal({ children, onClose, wide }: { children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`}>
        <button className="modal-x" onClick={onClose} aria-label="Close">
          ×
        </button>
        {children}
      </div>
    </div>
  )
}

function DetailModal({
  p,
  url,
  onClose,
  onSave,
  onDelete,
}: {
  p: Painting
  url?: string
  onClose: () => void
  onSave: (patch: Partial<Painting>) => void
  onDelete: () => void
}) {
  const [artist, setArtist] = useState(p.artist || '')
  const [source, setSource] = useState(p.source_url || '')
  const [confirm, setConfirm] = useState(false)
  return (
    <Modal onClose={onClose} wide>
      <div className="detail">
        <div className="detail-img">{url && <img src={url} alt="" />}</div>
        <div className="detail-side">
          <label>
            Artist
            <input
              value={artist}
              placeholder="Who painted it?"
              onChange={(e) => setArtist(e.target.value)}
              onBlur={() => artist !== (p.artist || '') && onSave({ artist: artist || null })}
            />
          </label>
          <label>
            Where it’s from
            <input
              value={source}
              placeholder="Link to the post or page"
              onChange={(e) => setSource(e.target.value)}
              onBlur={() => source !== (p.source_url || '') && onSave({ source_url: source || null })}
            />
          </label>
          {p.source_url && (
            <a className="src" href={p.source_url} target="_blank" rel="noreferrer">
              Open {hostOf(p.source_url)} ↗
            </a>
          )}
          <div className="detail-del">
            {confirm ? (
              <>
                <span>Remove this painting from your boards?</span>
                <button className="btn danger sm" onClick={onDelete}>
                  Remove
                </button>
                <button className="btn ghost sm" onClick={() => setConfirm(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <button className="link danger" onClick={() => setConfirm(true)}>
                Remove painting
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}

const PENDING_NAME_KEY = 'bp_pending_first_name'

function cleanName(s: string) {
  return String(s).replace(/\s+/g, ' ').trim().slice(0, 50)
}

function hasPendingName() {
  try {
    return Boolean(cleanName(localStorage.getItem(PENDING_NAME_KEY) || ''))
  } catch {
    return false
  }
}

// One-time ask for painters who signed in before the name field existed
function NamePrompt() {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')

  const save = async (ev: React.FormEvent) => {
    ev.preventDefault()
    const n = cleanName(name)
    if (!n) return setErr('Please enter your first name.')
    setErr('')
    setSaving(true)
    const { error } = await supabase.auth.updateUser({ data: { first_name: n } })
    setSaving(false)
    if (error) setErr('That didn’t save. Please try again.')
  }

  return (
    <div className="signin">
      <div className="signin-card">
        <div className="brand">{APP_NAME}</div>
        <div className="tagline">{TAGLINE}</div>
        <h1>What’s your first name?</h1>
        <form onSubmit={save} className="gate-form">
          <input
            autoFocus
            autoComplete="given-name"
            placeholder="First name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Open my boards'}
          </button>
        </form>
        {err && <p className="err">{err}</p>}
      </div>
    </div>
  )
}

function SignIn() {
  const [firstName, setFirstName] = useState(() => {
    try {
      return localStorage.getItem(PENDING_NAME_KEY) || ''
    } catch {
      return ''
    }
  })
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [stage, setStage] = useState<'email' | 'code'>('email')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')
  const [resent, setResent] = useState(false)

  const send = async (ev?: React.FormEvent) => {
    ev?.preventDefault()
    const n = cleanName(firstName)
    if (!n) return setErr('Please enter your first name.')
    const e = email.trim().toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(e)) return setErr('That email doesn’t look right.')
    setErr('')
    try {
      localStorage.setItem(PENDING_NAME_KEY, n)
    } catch {}
    setSending(true)
    const { error } = await supabase.auth.signInWithOtp({
      email: e,
      options: { shouldCreateUser: true, data: { first_name: n } },
    })
    setSending(false)
    if (error) return setErr(error.message)
    setEmail(e)
    setStage('code')
  }

  const verify = async (ev: React.FormEvent) => {
    ev.preventDefault()
    const t = code.replace(/\s/g, '')
    if (t.length < 6) return setErr('Enter the code from your email.')
    setErr('')
    setSending(true)
    const { error } = await supabase.auth.verifyOtp({ email, token: t, type: 'email' })
    setSending(false)
    if (error) setErr('That code didn’t work. Check it, or send a new one.')
  }

  return (
    <div className="signin">
      <div className="signin-card">
        <div className="brand">{APP_NAME}</div>
        {stage === 'email' ? (
          <>
            <div className="tagline">{TAGLINE}</div>
            <h1>Find your BrushPrint</h1>
            <p className="intro">
              Your BrushPrint is the look that makes your work recognizable from across the room, before anyone reads
              the signature. Gather the art you love, then curate it down to the style you’re aiming for.
            </p>
            <p>
              Your boards save to your email, so you can open them on your phone or your computer. No password. We’ll
              send you a code to sign in.
            </p>
            <form onSubmit={send} className="gate-form stack" id="brushprint-signin" name="brushprint-signin">
              <input
                autoFocus
                name="first_name"
                autoComplete="given-name"
                placeholder="First name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                required
              />
              <input
                type="email"
                name="email"
                autoComplete="email"
                required
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <button className="btn primary" disabled={sending}>
                {sending ? 'Sending…' : 'Send my code'}
              </button>
            </form>
          </>
        ) : (
          <>
            <h1>Check your email</h1>
            <p>
              We sent a sign-in code to <strong>{email}</strong>. Enter it here.
            </p>
            <form onSubmit={verify} className="gate-form">
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                placeholder="Code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="code-input"
              />
              <button className="btn primary" disabled={sending}>
                {sending ? 'Checking…' : 'Open my boards'}
              </button>
            </form>
            <div className="signin-minor">
              <button
                className="link"
                onClick={async () => {
                  await send()
                  setResent(true)
                }}
              >
                {resent ? 'Sent again' : 'Send a new code'}
              </button>
              <button
                className="link"
                onClick={() => {
                  setStage('email')
                  setCode('')
                  setErr('')
                }}
              >
                Use a different email
              </button>
            </div>
          </>
        )}
        {err && <p className="err">{err}</p>}
        <p className="fine">
          By signing in, you join Chelsea Lang’s email list for painting lessons and news. Unsubscribe any time. Images
          you add are private to you unless you share them, and are for your own reference.
        </p>
      </div>
    </div>
  )
}

function WaitingForPins({ onCancel }: { onCancel: () => void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 3500)
    return () => clearTimeout(t)
  }, [])
  return (
    <Modal onClose={onCancel}>
      <h2>Getting your Pinterest pins…</h2>
      {!slow ? (
        <p>One moment.</p>
      ) : (
        <>
          <p>
            Your pins didn’t come through on their own. They’re copied, though: press <strong>Cmd+V</strong> (Mac) or{' '}
            <strong>Ctrl+V</strong> (Windows) now to paste them in.
          </p>
          <p className="fine">If that doesn’t work, go back to your Pinterest tab and click Open in BrushPrint again.</p>
        </>
      )}
      <button className="btn ghost" onClick={onCancel}>
        Cancel
      </button>
    </Modal>
  )
}

function BookmarkletInstall() {
  const ref = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    ref.current?.setAttribute('href', bookmarkletHref(location.origin))
  }, [])
  return (
    <details className="bm-install">
      <summary>Big board? Bring in every pin at once</summary>
      <p>This works on a computer, for boards of any size, including secret boards. You set it up once.</p>
      <ol>
        <li>
          Show your bookmarks bar: press <strong>Cmd+Shift+B</strong> (Mac) or <strong>Ctrl+Shift+B</strong> (Windows).
        </li>
        <li>
          Drag this button up onto your bookmarks bar:{' '}
          <a ref={ref} className="bm-button" onClick={(e) => e.preventDefault()} title="Drag me to your bookmarks bar">
            Send to BrushPrint
          </a>
        </li>
        <li>Open one of your boards on Pinterest and click <strong>Send to BrushPrint</strong> in your bookmarks bar.</li>
        <li>
          It scrolls your whole board and collects every pin. When it’s done, click <strong>Open in BrushPrint</strong>{' '}
          and choose which ones to bring in.
        </li>
      </ol>
      <p className="fine">Using board sections? Open each section and run it there too.</p>
    </details>
  )
}

function PinterestPicker({
  initialLink,
  initialPins,
  boardName,
  canPortfolio,
  defaultBoard,
  onClose,
  onImport,
}: {
  initialLink: string
  initialPins?: BoardPin[]
  boardName?: string
  canPortfolio?: boolean
  defaultBoard?: Board
  onClose: () => void
  onImport: (pins: BoardPin[], board: Board) => void
}) {
  const [link, setLink] = useState(initialLink)
  const [pins, setPins] = useState<BoardPin[] | null>(initialPins || null)
  const [picked, setPicked] = useState<Set<string>>(() => new Set((initialPins || []).map((p) => p.id)))
  const [target, setTarget] = useState<Board>(defaultBoard || 'taste')
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  const load = async (l: string) => {
    if (!l.trim()) return
    setLoading(true)
    setErr('')
    setPins(null)
    try {
      const ps = await fetchPinterestBoard(l)
      setPins(ps)
      setPicked(new Set())
    } catch (e: any) {
      setErr(e.message)
    }
    setLoading(false)
  }

  useEffect(() => {
    if (initialLink) load(initialLink)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })

  return (
    <Modal onClose={onClose} wide>
      <h2>{initialPins ? `Import ${boardName ? `“${boardName}”` : 'your Pinterest board'}` : 'Import from a Pinterest board'}</h2>
      {initialPins ? (
        <p>All {initialPins.length} pins are selected. Tap any you want to leave out, then import.</p>
      ) : (
        <p>Paste the link to one of your public boards. Then pick the paintings you want to bring over.</p>
      )}
      {!initialPins && <BookmarkletInstall />}
      {!initialPins && <form
        className="gate-form"
        onSubmit={(e) => {
          e.preventDefault()
          load(link)
        }}
      >
        <input
          type="url"
          autoFocus={!initialLink}
          placeholder="https://www.pinterest.com/yourname/boardname/"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <button className="btn" disabled={loading || !link.trim()}>
          {loading ? 'Loading…' : 'Show pins'}
        </button>
      </form>}
      {err && <p className="err">{err}</p>}
      {pins && (
        <>
          <div className="pick-bar">
            <span>
              {picked.size} of {pins.length} selected
            </span>
            <button className="link" onClick={() => setPicked(new Set(pins.map((p) => p.id)))}>
              Select all
            </button>
            <button className="link" onClick={() => setPicked(new Set())}>
              Clear
            </button>
          </div>
          <div className="pick-grid">
            {pins.map((p) => (
              <button
                key={p.id}
                className={`pick ${picked.has(p.id) ? 'on' : ''}`}
                onClick={() => toggle(p.id)}
                title={p.title}
              >
                <img src={p.thumb} alt={p.title} loading="lazy" referrerPolicy="no-referrer" />
                <span className="pick-check">{picked.has(p.id) ? '✓' : ''}</span>
              </button>
            ))}
          </div>
          {!initialPins && (
            <p className="fine">
              Pinterest shares only a board’s most recent pins this way. For the whole board, use the Send to
              BrushPrint button above.
            </p>
          )}
          {canPortfolio && (
            <label className="board-select">
              Add to
              <select value={target} onChange={(e) => setTarget(e.target.value as Board)}>
                <option value="taste">Taste Inspiration</option>
                <option value="portfolio">Your Work</option>
              </select>
            </label>
          )}
          <div className="pick-actions">
            <button className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={!picked.size}
              onClick={() => onImport(pins.filter((p) => picked.has(p.id)), target)}
            >
              Import {picked.size || ''} painting{picked.size === 1 ? '' : 's'}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}

function ShareModal({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [enabled, setEnabled] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    supabase
      .from('profiles')
      .select('share_enabled, share_token')
      .eq('id', userId)
      .single()
      .then(({ data }) => {
        if (data) {
          setEnabled(data.share_enabled)
          setToken(data.share_token)
        }
        setLoading(false)
      })
  }, [userId])
  const toggle = async () => {
    const t = token || crypto.randomUUID()
    const next = !enabled
    setEnabled(next)
    setToken(t)
    await supabase.from('profiles').update({ share_enabled: next, share_token: t }).eq('id', userId)
  }
  const link = token ? `${location.origin}/s/${token}` : ''
  return (
    <Modal onClose={onClose}>
      <h2>Share your boards</h2>
      <p>Turn on a view-only link to show your boards to your mentor or a friend. They can look but can’t change anything.</p>
      {loading ? (
        <p>Loading…</p>
      ) : (
        <>
          <label className="toggle">
            <input type="checkbox" checked={enabled} onChange={toggle} />
            <span>{enabled ? 'Sharing is on. Uncheck this box to turn it off.' : 'Check this box to turn on sharing'}</span>
          </label>
          {enabled && link && (
            <div className="share-link">
              <input readOnly value={link} onFocus={(e) => e.target.select()} />
              <button
                className="btn primary"
                onClick={() => {
                  navigator.clipboard.writeText(link)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 2000)
                }}
              >
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </div>
          )}
          <p className="fine">Anyone with the link can view your boards. Turn sharing off any time to stop the link from working.</p>
        </>
      )}
    </Modal>
  )
}

// ======================================================================
// Shared, read-only view
// ======================================================================

function SharedView({ token }: { token: string }) {
  const [data, setData] = useState<{ notes: Record<string, any>; paintings: Painting[] } | null | 'missing'>(null)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [tab, setTab] = useState<'style' | 'portfolio' | 'taste' | 'notes' | 'guides'>('style')
  const [open, setOpen] = useState<Painting | null>(null)

  useEffect(() => {
    supabase.rpc('get_shared_boards', { token }).then(async ({ data, error }) => {
      if (error || !data) return setData('missing')
      setData(data)
      const paths = (data.paintings as Painting[]).flatMap((p) => [p.thumb_path, p.path])
      setUrls(await signUrls(paths))
    })
  }, [token])

  if (data === null) return <div className="center-msg">Loading…</div>
  if (data === 'missing') return <div className="center-msg">This board isn’t shared right now.</div>

  const taste = data.paintings.filter((p) => p.board === 'taste')
  const style = taste.filter((p) => p.style_status === 'keep').sort((a, b) => (a.style_order ?? 0) - (b.style_order ?? 0))
  const portfolio = data.paintings.filter((p) => p.board === 'portfolio')
  const tabs = [
    { k: 'style', l: `Style board (${style.length})` },
    { k: 'portfolio', l: `Their work (${portfolio.length})` },
    { k: 'taste', l: `Taste (${taste.length})` },
    { k: 'notes', l: 'Gap Map' },
    { k: 'guides', l: 'Guide paintings' },
  ] as const

  return (
    <div className="app">
      <header className="top">
        <div className="brand">{APP_NAME}</div>
        <nav className="steps">
          {tabs.map((t) => (
            <button key={t.k} className={`step-tab ${tab === t.k ? 'on' : ''}`} onClick={() => setTab(t.k)}>
              <span className="lbl">{t.l}</span>
            </button>
          ))}
        </nav>
        <div className="top-actions">
          <span className="viewonly">View only</span>
        </div>
      </header>
      <main className="content">
        {tab === 'notes' ? (
          <div className="notes wide">
            {GAP_GROUPS.map((g) => (
              <div key={g.group} className="gap-side">
                <h2>{g.group}</h2>
                {g.items.map((c) => (
                  <div key={c.key} className="note">
                    <span className="note-h">{c.label}</span>
                    <div className="note-pair">
                      <div>
                        <span className="note-sub">In their Style Inspiration</span>
                        <p className="note-read">{gapNote(data.notes || {}, c.key, 'see') || <em>No notes</em>}</p>
                      </div>
                      <div>
                        <span className="note-sub">In their work</span>
                        <p className="note-read">{gapNote(data.notes || {}, c.key, 'gap') || <em>No notes</em>}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
            <div className="gap-side">
              <div className="note">
                <span className="note-h">{GAP_PLAN.label}</span>
                <p className="note-read">{data.notes?.[GAP_PLAN.key] || <em>No notes</em>}</p>
              </div>
            </div>
          </div>
        ) : tab === 'guides' ? (
          <SharedGuides guides={(data.notes?.guides as Record<string, string[]>) || {}} style={style} urls={urls} />
        ) : (
          <Masonry items={tab === 'style' ? style : tab === 'portfolio' ? portfolio : taste} urls={urls} onOpen={setOpen} />
        )}
      </main>
      {open && (
        <Modal onClose={() => setOpen(null)} wide>
          <div className="detail">
            <div className="detail-img">
              <img src={urls[open.path] || urls[open.thumb_path]} alt="" />
            </div>
            <div className="detail-side">
              {open.artist && <p><strong>{open.artist}</strong></p>}
              {open.source_url && (
                <a className="src" href={open.source_url} target="_blank" rel="noreferrer">
                  Open {hostOf(open.source_url)} ↗
                </a>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
