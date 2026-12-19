import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, vslUrl, type Painting, type Project, type Pick } from './lib'
import { Thumb } from './App'
import { ArrangeGrid, StyleBoardView } from './Arrange'

// ---------------------------------------------------------------------------
// Mentee access
// ---------------------------------------------------------------------------

export function useMentee(userId?: string) {
  const [isMentee, setIsMentee] = useState<boolean | null>(null)
  useEffect(() => {
    if (!userId) return
    supabase
      .from('mentee_access')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle()
      .then(({ data }) => setIsMentee(Boolean(data)))
  }, [userId])
  return [isMentee, setIsMentee] as const
}

export function LockIcon() {
  return (
    <svg className="lock" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  )
}

export function Locked({
  title,
  what,
  onUnlocked,
}: {
  title: string
  what: string
  onUnlocked: () => void
}) {
  const [code, setCode] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const redeem = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!code.trim()) return
    setBusy(true)
    setErr('')
    const { data, error } = await supabase.rpc('redeem_mentee_code', { p_code: code })
    setBusy(false)
    if (error || !data) return setErr('That code didn’t work. Check it and try again.')
    onUnlocked()
  }
  return (
    <section className="locked">
      <div className="locked-badge">
        <LockIcon /> Mentee tool
      </div>
      <h1>{title}</h1>
      <p className="intro">{what}</p>
      <p className="intro">This tool is for mentees in the Alla Prima Bootcamp.</p>
      <a
        className="btn primary"
        href={vslUrl('locked_tool')}
        onClick={(e) => (e.currentTarget.href = vslUrl('locked_tool'))}
        target="_blank"
        rel="noreferrer"
      >
        Click here to learn how it works
      </a>
      <form className="unlock" onSubmit={redeem}>
        <label>
          Already a mentee? Enter your code
          <span className="unlock-row">
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Mentee code" autoComplete="off" />
            <button className="btn" disabled={busy || !code.trim()}>
              {busy ? 'Checking…' : 'Unlock'}
            </button>
          </span>
        </label>
        {err && <p className="err">{err}</p>}
      </form>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Projects data
// ---------------------------------------------------------------------------

export function useProjects(enabled: boolean) {
  const [projects, setProjects] = useState<Project[]>([])
  const [picks, setPicks] = useState<Pick[]>([])
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async () => {
    const [p, k] = await Promise.all([
      supabase.from('projects').select('*').order('created_at'),
      supabase.from('project_picks').select('*'),
    ])
    setProjects((p.data as Project[]) || [])
    setPicks((k.data as Pick[]) || [])
    setLoaded(true)
  }, [])

  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])

  const create = async (name: string) => {
    const { data, error } = await supabase.from('projects').insert({ name }).select().single()
    if (error) throw error
    setProjects((ps) => [...ps, data as Project])
    return data as Project
  }
  const rename = async (id: string, name: string) => {
    setProjects((ps) => ps.map((p) => (p.id === id ? { ...p, name } : p)))
    await supabase.from('projects').update({ name }).eq('id', id)
  }
  const remove = async (id: string) => {
    setProjects((ps) => ps.filter((p) => p.id !== id))
    setPicks((ks) => ks.filter((k) => k.project_id !== id))
    await supabase.from('projects').delete().eq('id', id)
  }
  const pick = async (project_id: string, painting_id: string, status: 'keep' | 'skip' | null) => {
    setPicks((ks) => {
      const rest = ks.filter((k) => !(k.project_id === project_id && k.painting_id === painting_id))
      return status ? [...rest, { project_id, painting_id, status, created_at: new Date().toISOString() }] : rest
    })
    if (status) await supabase.from('project_picks').upsert({ project_id, painting_id, status })
    else await supabase.from('project_picks').delete().eq('project_id', project_id).eq('painting_id', painting_id)
  }
  // Save a project board's own order in ONE request. Only kept paintings are arranged.
  const setOrders = async (project_id: string, updates: { id: string; order: number }[]): Promise<boolean> => {
    if (!updates.length) return true
    const byId = new Map(updates.map((u) => [u.id, u.order]))
    setPicks((ks) =>
      ks.map((k) => (k.project_id === project_id && byId.has(k.painting_id) ? { ...k, position: byId.get(k.painting_id)! } : k)),
    )
    const { error } = await supabase
      .from('project_picks')
      .upsert(updates.map((u) => ({ project_id, painting_id: u.id, status: 'keep', position: u.order })))
    return !error
  }
  return { projects, picks, loaded, create, rename, remove, pick, setOrders }
}

export type ProjectsApi = ReturnType<typeof useProjects>

// paintings on a project board, in the order the painter arranged it.
// Paintings not arranged yet (new picks, or boards never rearranged) follow, in Style Inspiration order.
export function projectBoard(style: Painting[], picks: Pick[], projectId: string) {
  const pos = new Map<string, number | null>()
  for (const k of picks) if (k.project_id === projectId && k.status === 'keep') pos.set(k.painting_id, k.position ?? null)
  const kept = style.filter((p) => pos.has(p.id))
  const placed = kept.filter((p) => pos.get(p.id) != null).sort((a, b) => (pos.get(a.id) as number) - (pos.get(b.id) as number))
  const rest = kept.filter((p) => pos.get(p.id) == null)
  return [...placed, ...rest]
}

// ---------------------------------------------------------------------------
// Project Boards step
// ---------------------------------------------------------------------------

type View = { kind: 'list' } | { kind: 'new' } | { kind: 'ready'; id: string } | { kind: 'curate'; id: string } | { kind: 'board'; id: string }

export function ProjectsStep({
  api,
  style,
  urls,
  onOpen,
  goTaste,
  goCut,
}: {
  api: ProjectsApi
  style: Painting[]
  urls: Record<string, string>
  onOpen: (p: Painting) => void
  goTaste: () => void
  goCut: () => void
}) {
  const [view, setView] = useState<View>({ kind: 'list' })
  const [name, setName] = useState('')
  const [err, setErr] = useState('')

  if (!api.loaded) return <div className="center-msg">Loading your projects…</div>

  const project = 'id' in view ? api.projects.find((p) => p.id === view.id) : undefined
  const pendingFor = (id: string) => {
    const decided = new Set(api.picks.filter((k) => k.project_id === id).map((k) => k.painting_id))
    return style.filter((p) => !decided.has(p.id))
  }

  if (view.kind === 'new')
    return (
      <section>
        <h1>Start a project board</h1>
        <p className="intro">
          Give this project a label you’ll recognize, like the name of a series, a show, or the painting you’re planning.
        </p>
        <form
          className="gate-form narrow"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!name.trim()) return
            try {
              const p = await api.create(name.trim())
              setName('')
              setView({ kind: 'ready', id: p.id })
            } catch (x: any) {
              setErr(x.message)
            }
          }}
        >
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name" />
          <button className="btn primary" disabled={!name.trim()}>
            Next
          </button>
        </form>
        {err && <p className="err">{err}</p>}
        <button className="link" onClick={() => setView({ kind: 'list' })}>
          Back to projects
        </button>
      </section>
    )

  if (view.kind === 'ready' && project)
    return (
      <section>
        <div className="eyebrow-sm">{project.name}</div>
        <h1>Is your Style Inspiration up to date?</h1>
        <p className="intro">
          Your project board is curated from your Style Inspiration. Before you start, make sure every painting that
          inspires this project is on it. Found something new? Add it to Taste Inspiration, then curate it into your
          Style Inspiration.
        </p>
        <div className="ready-actions">
          <button className="btn primary" onClick={() => setView({ kind: 'curate', id: project.id })} disabled={!style.length}>
            Yes, it’s all there. Start curating
          </button>
          <button className="btn" onClick={goTaste}>
            Add to Taste Inspiration
          </button>
          <button className="btn" onClick={goCut}>
            Curate my Style Inspiration
          </button>
        </div>
        {!style.length && <p className="empty">Your Style Inspiration board is empty, so there’s nothing to curate yet.</p>}
      </section>
    )

  if (view.kind === 'curate' && project)
    return (
      <ProjectCurate
        project={project}
        style={style}
        pending={pendingFor(project.id)}
        urls={urls}
        api={api}
        done={() => setView({ kind: 'board', id: project.id })}
      />
    )

  if (view.kind === 'board' && project) {
    const board = projectBoard(style, api.picks, project.id)
    const pending = pendingFor(project.id)
    return (
      <section>
        <button className="link back" onClick={() => setView({ kind: 'list' })}>
          ← All projects
        </button>
        <ProjectTitle project={project} api={api} />
        <p className="intro">
          {board.length} painting{board.length === 1 ? '' : 's'} from your Style Inspiration made this project board.
        </p>
        {pending.length > 0 && (
          <div className="notice">
            {pending.length} painting{pending.length === 1 ? ' is' : 's are'} new to your Style Inspiration since you
            curated this project.
            <button className="btn sm" onClick={() => setView({ kind: 'curate', id: project.id })}>
              Curate {pending.length === 1 ? 'it' : 'them'}
            </button>
          </div>
        )}
        <div className="board-actions">
          <button className="btn" onClick={() => setView({ kind: 'ready', id: project.id })}>
            Add more paintings
          </button>
          <ReviewToggle project={project} style={style} urls={urls} api={api} />
          <DeleteProject onDelete={() => { api.remove(project.id); setView({ kind: 'list' }) }} />
        </div>
        {board.length ? (
          <ProjectArrange project={project} board={board} urls={urls} api={api} onOpen={onOpen} />
        ) : (
          <p className="empty">Nothing on this board yet.</p>
        )}
      </section>
    )
  }

  // list
  return (
    <section>
      <h1>Project boards</h1>
      <p className="intro">
        Your Style Inspiration is your direction overall. A project board narrows it to one series, show or painting,
        so you can plan that body of work with only the paintings that matter for it.
      </p>
      <button className="btn primary" onClick={() => setView({ kind: 'new' })}>
        Start a project board
      </button>
      {api.projects.length > 0 && (
        <div className="project-list">
          {api.projects.map((p) => {
            const board = projectBoard(style, api.picks, p.id)
            return (
              <button key={p.id} className="project-card" onClick={() => setView({ kind: 'board', id: p.id })}>
                <div className="project-thumbs">
                  {board.slice(0, 4).map((x) => (
                    <Thumb key={x.id} p={x} urls={urls} />
                  ))}
                  {!board.length && <div className="project-empty">Not curated yet</div>}
                </div>
                <div className="project-name">{p.name}</div>
                <div className="project-meta">
                  {board.length} painting{board.length === 1 ? '' : 's'}
                </div>
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}

function ProjectArrange({
  project,
  board,
  urls,
  api,
  onOpen,
}: {
  project: Project
  board: Painting[]
  urls: Record<string, string>
  api: ProjectsApi
  onOpen: (p: Painting) => void
}) {
  const [mode, setMode] = useState<'edit' | 'view'>(() => {
    try {
      return localStorage.getItem('sb_project_mode') === 'edit' ? 'edit' : 'view'
    } catch {
      return 'view'
    }
  })
  const [err, setErr] = useState('')
  useEffect(() => {
    try {
      localStorage.setItem('sb_project_mode', mode)
    } catch {}
  }, [mode])
  // ArrangeGrid orders by style_order, so hand it this board's own positions in that slot
  const items = useMemo(() => {
    const pos = new Map(api.picks.filter((k) => k.project_id === project.id).map((k) => [k.painting_id, k.position ?? null]))
    return board.map((p) => ({ ...p, style_order: pos.get(p.id) ?? null }))
  }, [board, api.picks, project.id])
  return (
    <>
      <div className="arrange-head">
        <div className="mode-toggle" role="tablist" aria-label="Arrange or view">
          <button role="tab" aria-selected={mode === 'edit'} className={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')}>
            Rearrange
          </button>
          <button role="tab" aria-selected={mode === 'view'} className={mode === 'view' ? 'on' : ''} onClick={() => setMode('view')}>
            View board
          </button>
        </div>
      </div>
      {err && <p className="err">{err}</p>}
      {mode === 'view' ? (
        <StyleBoardView items={board} urls={urls} onOpen={onOpen} />
      ) : (
        <>
          <p className="intro tip">
            Drag paintings to arrange this board. This order is for this project only; your Style Inspiration stays as it is.
            Click paintings to select several at once (hold Shift to select a whole run), then move them to the top, middle or
            bottom. Double-click to see one up close.
          </p>
          <div className="well">
            <ArrangeGrid
              items={items}
              urls={urls}
              removeTitle="Take off this project board"
              onSetOrders={async (updates) => {
                const ok = await api.setOrders(project.id, updates)
                setErr(ok ? '' : 'That change didn’t save. Check your connection.')
              }}
              onRemove={(p) => api.pick(project.id, p.id, 'skip')}
              onOpen={onOpen}
            />
          </div>
        </>
      )}
    </>
  )
}

function ProjectTitle({ project, api }: { project: Project; api: ProjectsApi }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(project.name)
  if (editing)
    return (
      <form
        className="gate-form narrow"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) api.rename(project.id, name.trim())
          setEditing(false)
        }}
      >
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary">Save</button>
      </form>
    )
  return (
    <h1 className="project-title">
      {project.name}{' '}
      <button className="link small" onClick={() => setEditing(true)}>
        Rename
      </button>
    </h1>
  )
}

function DeleteProject({ onDelete }: { onDelete: () => void }) {
  const [confirm, setConfirm] = useState(false)
  return confirm ? (
    <span className="confirm-inline">
      Delete this project board? Your paintings stay on your other boards.
      <button className="btn danger sm" onClick={onDelete}>
        Delete
      </button>
      <button className="btn ghost sm" onClick={() => setConfirm(false)}>
        Keep it
      </button>
    </span>
  ) : (
    <button className="link danger" onClick={() => setConfirm(true)}>
      Delete project
    </button>
  )
}

function ReviewToggle({ project, style, urls, api }: { project: Project; style: Painting[]; urls: Record<string, string>; api: ProjectsApi }) {
  const [open, setOpen] = useState(false)
  if (!open)
    return (
      <button className="btn" onClick={() => setOpen(true)}>
        Change picks
      </button>
    )
  const status = (id: string) => api.picks.find((k) => k.project_id === project.id && k.painting_id === id)?.status
  return (
    <div className="review-overlay">
      <div className="review-head">
        <h2>Change picks for {project.name}</h2>
        <p>Tap a painting to switch it between in and out.</p>
        <button className="btn primary" onClick={() => setOpen(false)}>
          Done
        </button>
      </div>
      <div className="well">
        <div className="masonry">
          {style.map((p) => {
            const s = status(p.id)
            return (
              <button
                key={p.id}
                className={`tile pick ${s === 'keep' ? 'kept' : 'skipped'}`}
                onClick={() => api.pick(project.id, p.id, s === 'keep' ? 'skip' : 'keep')}
              >
                <Thumb p={p} urls={urls} />
                <span className="badge">{s === 'keep' ? 'In' : 'Out'}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function ProjectCurate({
  project,
  style,
  pending,
  urls,
  api,
  done,
}: {
  project: Project
  style: Painting[]
  pending: Painting[]
  urls: Record<string, string>
  api: ProjectsApi
  done: () => void
}) {
  const [history, setHistory] = useState<string[]>([])
  const current = pending[0]

  const decide = useCallback(
    (keep: boolean) => {
      if (!current) return
      api.pick(project.id, current.id, keep ? 'keep' : 'skip')
      setHistory((h) => [...h, current.id])
    },
    [current, api, project.id],
  )
  const undo = () => {
    const last = history[history.length - 1]
    if (!last) return
    api.pick(project.id, last, null)
    setHistory((h) => h.slice(0, -1))
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') decide(true)
      if (e.key === 'ArrowLeft') decide(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [decide])

  useEffect(() => {
    if (!current) done()
  }, [current, done])

  if (!current) return null
  const decidedCount = style.length - pending.length
  return (
    <section className="cut">
      <div className="eyebrow-sm">{project.name}</div>
      <h1>Curate this project board</h1>
      <p className="intro">Go through your Style Inspiration one painting at a time. Keep only what speaks to this project.</p>
      <div className="cut-card">
        <div className="cut-img">
          <Thumb p={current} urls={urls} full />
        </div>
        <div className="cut-side">
          <div className="cut-progress">
            {decidedCount + 1} of {style.length}
          </div>
          <h2>Does this belong in “{project.name}”?</h2>
          <p>Keep it if it shows something you want this project to have: the mood, the light, the color, the handling or the composition.</p>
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
            <button className="link" onClick={done}>
              Finish later
            </button>
          </div>
          <p className="kbd-hint">Keys: ← skip, → keep</p>
        </div>
      </div>
    </section>
  )
}
