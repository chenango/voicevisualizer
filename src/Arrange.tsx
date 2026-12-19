import { useEffect, useRef, useState } from 'react'
import {
  DndContext, closestCenter, PointerSensor, TouchSensor, KeyboardSensor, useSensor, useSensors, DragOverlay,
  type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, useSortable, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Painting } from './lib'
import { Thumb } from './App'

type OrderUpdate = { id: string; order: number }

// Give every painting a clean 1..n order if any are missing or tied
function normalized(list: Painting[]) {
  let ok = true
  for (let i = 0; i < list.length; i++) {
    const o = list[i].style_order
    if (o == null || (i > 0 && !(o > (list[i - 1].style_order as number)))) ok = false
  }
  if (ok) return { list, updates: [] as OrderUpdate[] }
  const fixed = list.map((p, i) => ({ ...p, style_order: i + 1 }))
  return { list: fixed, updates: fixed.map((p) => ({ id: p.id, order: p.style_order as number })) }
}

export function ArrangeGrid({
  items,
  urls,
  onSetOrders,
  onRemove,
  onOpen,
  removeTitle = 'Take off style board',
}: {
  items: Painting[]
  urls: Record<string, string>
  onSetOrders: (updates: OrderUpdate[]) => void
  onRemove: (p: Painting) => void
  onOpen: (p: Painting) => void
  removeTitle?: string
}) {
  const [order, setOrder] = useState(items)
  const [active, setActive] = useState<Painting | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [note, setNote] = useState('')
  useEffect(() => setOrder(items), [items])
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(''), 2500)
    return () => clearTimeout(t)
  }, [note])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const commit = (list: Painting[], updates: OrderUpdate[]) => {
    setOrder(list)
    if (updates.length) onSetOrders(updates)
  }

  // a drag ends with a mouse-up that the browser also reports as a click; ignore that click
  const justDragged = useRef(false)
  const onStart = (e: DragStartEvent) => {
    justDragged.current = true
    setActive(order.find((p) => p.id === e.active.id) || null)
  }
  const onEnd = (e: DragEndEvent) => {
    setActive(null)
    setTimeout(() => (justDragged.current = false), 0)
    const { active, over } = e
    if (!over || active.id === over.id) return
    const from = order.findIndex((p) => p.id === active.id)
    const to = order.findIndex((p) => p.id === over.id)
    // Check the order BEFORE the move. Checking after the move always looked broken
    // (the dragged painting still carries its old number), so every drag re-saved the whole board.
    const start = normalized(order)
    if (start.updates.length) {
      const fixed = arrayMove(start.list, from, to).map((p, i) => ({ ...p, style_order: i + 1 }))
      return commit(fixed, fixed.map((p) => ({ id: p.id, order: p.style_order as number })))
    }
    // only the dragged painting changes: put it halfway between its new neighbors
    const list = arrayMove(start.list, from, to)
    const prev = list[to - 1]?.style_order
    const next = list[to + 1]?.style_order
    const o = prev == null ? (next as number) - 1 : next == null ? prev + 1 : (prev + next) / 2
    if (prev != null && next != null && next - prev < 1e-6) {
      const fixed = list.map((p, i) => ({ ...p, style_order: i + 1 }))
      return commit(fixed, fixed.map((p) => ({ id: p.id, order: p.style_order as number })))
    }
    list[to] = { ...list[to], style_order: o }
    commit(list, [{ id: list[to].id, order: o }])
  }

  const toggle = (id: string, shift: boolean) => {
    if (justDragged.current) return
    setSelected((sel) => {
      const n = new Set(sel)
      if (shift && anchor) {
        const a = order.findIndex((p) => p.id === anchor)
        const b = order.findIndex((p) => p.id === id)
        const [lo, hi] = a < b ? [a, b] : [b, a]
        for (let i = lo; i <= hi; i++) n.add(order[i].id)
      } else if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
    setAnchor(id)
  }

  const moveSelected = (where: 'top' | 'middle' | 'bottom') => {
    const start = normalized(order)
    const picked = start.list.filter((p) => selected.has(p.id))
    const rest = start.list.filter((p) => !selected.has(p.id))
    const k = picked.length
    if (!k) return
    let orders: number[]
    let list: Painting[]
    const first = rest[0]?.style_order ?? 0
    const last = rest[rest.length - 1]?.style_order ?? 0
    if (where === 'top' || !rest.length) {
      orders = picked.map((_, i) => first - (k - i))
      list = [...picked, ...rest]
    } else if (where === 'bottom') {
      orders = picked.map((_, i) => last + i + 1)
      list = [...rest, ...picked]
    } else {
      const m = Math.floor(rest.length / 2)
      const a = rest[m - 1]?.style_order
      const b = rest[m]?.style_order
      orders =
        a == null
          ? picked.map((_, i) => (b as number) - (k - i))
          : b == null
            ? picked.map((_, i) => a + i + 1)
            : picked.map((_, i) => a + ((b - a) * (i + 1)) / (k + 1))
      list = [...rest.slice(0, m), ...picked, ...rest.slice(m)]
    }
    const moved = picked.map((p, i) => ({ ...p, style_order: orders[i] }))
    const byId = new Map(moved.map((p) => [p.id, p]))
    list = list.map((p) => byId.get(p.id) || p)
    commit(list, [...start.updates.filter((u) => !byId.has(u.id)), ...moved.map((p) => ({ id: p.id, order: p.style_order as number }))])
    setSelected(new Set())
    setNote(`Moved ${k} painting${k === 1 ? '' : 's'} to the ${where}.`)
  }

  return (
    <>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => { setActive(null); setTimeout(() => (justDragged.current = false), 0) }}>
        <SortableContext items={order.map((p) => p.id)} strategy={rectSortingStrategy}>
          <div className="arrange-grid">
            {order.map((p, i) => (
              <SortableTile
                key={p.id}
                p={p}
                i={i}
                urls={urls}
                selected={selected.has(p.id)}
                onToggle={toggle}
                onRemove={onRemove}
                onOpen={onOpen}
                removeTitle={removeTitle}
              />
            ))}
          </div>
        </SortableContext>
        <DragOverlay>
          {active ? (
            <div className="arr-tile overlay">
              <Thumb p={active} urls={urls} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      {(selected.size > 0 || note) && (
        <div className="move-bar">
          {selected.size > 0 ? (
            <>
              <span className="move-count">{selected.size} selected</span>
              <button className="btn sm" onClick={() => moveSelected('top')}>
                Move to top
              </button>
              <button className="btn sm" onClick={() => moveSelected('middle')}>
                Move to middle
              </button>
              <button className="btn sm" onClick={() => moveSelected('bottom')}>
                Move to bottom
              </button>
              <button className="link" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </>
          ) : (
            <span className="move-count">{note}</span>
          )}
        </div>
      )}
    </>
  )
}

function SortableTile({
  p,
  i,
  urls,
  selected,
  onToggle,
  onRemove,
  onOpen,
  removeTitle,
}: {
  p: Painting
  i: number
  urls: Record<string, string>
  selected: boolean
  onToggle: (id: string, shift: boolean) => void
  onRemove: (p: Painting) => void
  onOpen: (p: Painting) => void
  removeTitle: string
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: p.id })
  return (
    <div
      ref={setNodeRef}
      className={`arr-tile ${isDragging ? 'dragging' : ''} ${selected ? 'selected' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
      onClick={(e) => onToggle(p.id, e.shiftKey)}
    >
      <span className="arr-num">{i + 1}</span>
      <span className="arr-check">{selected ? '✓' : ''}</span>
      <div className="arr-img" onDoubleClick={() => onOpen(p)}>
        <Thumb p={p} urls={urls} />
      </div>
      <button
        className="arr-x"
        title={removeTitle}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onRemove(p)
        }}
      >
        ×
      </button>
    </div>
  )
}

// ---------------- finished board view ----------------

// The board as it's meant to be seen: true proportions, no crop, no controls, in the painter's order
export function StyleBoardView({
  items,
  urls,
  onOpen,
}: {
  items: Painting[]
  urls: Record<string, string>
  onOpen: (p: Painting) => void
}) {
  const [size, setSize] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('sb_view_size'))
      return v >= 80 && v <= 420 ? v : 200
    } catch {
      return 200
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('sb_view_size', String(size))
    } catch {}
  }, [size])
  return (
    <>
      <label className="size-control">
        <span>Smaller</span>
        <input type="range" min={80} max={420} step={10} value={size} onChange={(e) => setSize(Number(e.target.value))} />
        <span>Bigger</span>
      </label>
      <div className="well">
        <div className="board-view">
          {items.map((p) => (
            <button key={p.id} className="bv-tile" style={{ height: `${size}px` }} onClick={() => onOpen(p)} title="See it up close">
              <Thumb p={p} urls={urls} full={size > 300} />
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

// ---------------- Reference Test grid ----------------

export type RefItem = { id: string; src: string; w: number; h: number }
type GridItem = { id: string; src?: string; ratio: number; isRef: boolean }

export function RefGrid({
  items,
  reveal,
  onReorder,
  onRemove,
}: {
  items: GridItem[]
  reveal: boolean
  onReorder: (ids: string[]) => void
  onRemove: (id: string) => void
}) {
  const [active, setActive] = useState<GridItem | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const ids = items.map((i) => i.id)
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={(e) => setActive(items.find((i) => i.id === e.active.id) || null)}
      onDragCancel={() => setActive(null)}
      onDragEnd={(e) => {
        setActive(null)
        const { active, over } = e
        if (!over || active.id === over.id) return
        onReorder(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))))
      }}
    >
      <SortableContext items={ids} strategy={rectSortingStrategy}>
        <div className="ref-grid">
          {items.map((it) => (
            <RefTile key={it.id} it={it} reveal={reveal} onRemove={onRemove} />
          ))}
        </div>
      </SortableContext>
      <DragOverlay>
        {active?.src ? <img className="ref-overlay" src={active.src} style={{ aspectRatio: active.ratio }} alt="" /> : null}
      </DragOverlay>
    </DndContext>
  )
}

function RefTile({ it, reveal, onRemove }: { it: GridItem; reveal: boolean; onRemove: (id: string) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: it.id })
  return (
    <div
      ref={setNodeRef}
      className={`ref-tile ${isDragging ? 'dragging' : ''} ${it.isRef && reveal ? 'revealed' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition, flexGrow: it.ratio, width: `${it.ratio * 190}px` }}
      {...attributes}
      {...listeners}
    >
      {it.src ? <img src={it.src} alt="" draggable={false} style={{ aspectRatio: it.ratio }} /> : <div className="ph" style={{ aspectRatio: it.ratio }} />}
      {it.isRef && reveal && (
        <button className="arr-x" title="Remove this reference" onPointerDown={(e) => e.stopPropagation()} onClick={() => onRemove(it.id)}>
          ×
        </button>
      )}
    </div>
  )
}
