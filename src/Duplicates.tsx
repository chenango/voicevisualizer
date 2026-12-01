import { useEffect, useMemo, useState } from 'react'
import { hashFromUrl, hashDistance, LOOKS_ALIKE, signUrls, type Painting } from './lib'

type Group = Painting[]

function groupAlike(items: Painting[]): Group[] {
  const withHash = items.filter((p) => p.phash)
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    const p = parent.get(x)!
    if (p === x) return x
    const r = find(p)
    parent.set(x, r)
    return r
  }
  withHash.forEach((p) => parent.set(p.id, p.id))
  for (let i = 0; i < withHash.length; i++)
    for (let j = i + 1; j < withHash.length; j++)
      if (hashDistance(withHash[i].phash!, withHash[j].phash!) <= LOOKS_ALIKE) parent.set(find(withHash[i].id), find(withHash[j].id))
  const groups = new Map<string, Painting[]>()
  withHash.forEach((p) => {
    const r = find(p.id)
    groups.set(r, [...(groups.get(r) || []), p])
  })
  return [...groups.values()].filter((g) => g.length > 1)
}

const area = (p: Painting) => (p.width || 0) * (p.height || 0)
// suggest keeping the sharpest copy; on a tie, the one added first
const suggestKeeper = (g: Group) =>
  [...g].sort((a, b) => area(b) - area(a) || a.created_at.localeCompare(b.created_at))[0].id

export function DuplicatesModal({
  items,
  urls,
  onClose,
  onUpdate,
  onDelete,
}: {
  items: Painting[]
  urls: Record<string, string>
  onClose: () => void
  onUpdate: (id: string, patch: Partial<Painting>) => void
  onDelete: (p: Painting) => void
}) {
  const missing = useMemo(() => items.filter((p) => !p.phash), [items])
  const [checked, setChecked] = useState(0)
  const [ready, setReady] = useState(missing.length === 0)
  const [keepers, setKeepers] = useState<Record<string, string>>({})
  const [removedCount, setRemovedCount] = useState(0)

  // Fingerprint any paintings added before duplicate detection existed
  useEffect(() => {
    if (ready) return
    let cancelled = false
    ;(async () => {
      const signed = await signUrls(missing.map((p) => p.thumb_path))
      const queue = [...missing]
      const worker = async () => {
        for (;;) {
          const p = queue.shift()
          if (!p || cancelled) return
          try {
            const hash = await hashFromUrl(signed[p.thumb_path])
            onUpdate(p.id, { phash: hash })
          } catch (e) {
            console.error(e)
          }
          setChecked((n) => n + 1)
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      if (!cancelled) setReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => (ready ? groupAlike(items) : []), [ready, items])
  const keeperOf = (g: Group) => {
    const chosen = keepers[g[0].id]
    return chosen && g.some((p) => p.id === chosen) ? chosen : suggestKeeper(g)
  }

  const resolve = (g: Group) => {
    const keepId = keeperOf(g)
    const keeper = g.find((p) => p.id === keepId)!
    const extras = g.filter((p) => p.id !== keepId)
    // if any copy was on the Style Inspiration board, make sure the one we keep is too
    const styled = g.filter((p) => p.style_status === 'keep')
    if (styled.length && keeper.style_status !== 'keep') {
      onUpdate(keeper.id, {
        style_status: 'keep',
        style_order: Math.min(...styled.map((p) => p.style_order ?? 0)),
      })
    }
    if (!keeper.source_url) {
      const src = extras.find((p) => p.source_url)?.source_url
      if (src) onUpdate(keeper.id, { source_url: src })
    }
    if (!keeper.artist) {
      const artist = extras.find((p) => p.artist)?.artist
      if (artist) onUpdate(keeper.id, { artist })
    }
    extras.forEach(onDelete)
    setRemovedCount((n) => n + extras.length)
  }

  return (
    <div className="review-overlay">
      <div className="review-head">
        <h2>Find duplicates</h2>
        <p>
          {!ready
            ? `Checking your paintings… ${checked} of ${missing.length}`
            : groups.length
              ? `${groups.length} painting${groups.length === 1 ? ' has' : 's have'} more than one copy. We’ve picked the sharpest copy of each to keep. Tap a different one to keep it instead.`
              : removedCount
                ? `All cleaned up. Removed ${removedCount} extra cop${removedCount === 1 ? 'y' : 'ies'}.`
                : 'No duplicates found.'}
        </p>
        {ready && groups.length > 1 && (
          <button className="btn" onClick={() => groups.forEach(resolve)}>
            Remove all extra copies
          </button>
        )}
        <button className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
      {groups.map((g) => {
        const keepId = keeperOf(g)
        return (
          <div key={g[0].id} className="dup-group">
            <div className="well dup-row">
              {g.map((p) => (
                <button
                  key={p.id}
                  className={`dup-item ${p.id === keepId ? 'keep' : 'extra'}`}
                  onClick={() => setKeepers((k) => ({ ...k, [g[0].id]: p.id }))}
                >
                  <img src={urls[p.thumb_path]} alt="" />
                  <span className="dup-badge">{p.id === keepId ? 'Keep' : 'Remove'}</span>
                  <span className="dup-size">
                    {p.width}×{p.height}
                  </span>
                </button>
              ))}
            </div>
            <button className="btn sm" onClick={() => resolve(g)}>
              Remove {g.length - 1 === 1 ? 'the extra copy' : `the ${g.length - 1} extra copies`}
            </button>
          </div>
        )
      })}
    </div>
  )
}

