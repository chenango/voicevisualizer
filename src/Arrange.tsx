import { useEffect, useState } from 'react'
import {
  DndContext, closestCenter, PointerSensor, TouchSensor, KeyboardSensor, useSensor, useSensors, DragOverlay,
  type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, useSortable, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Painting } from './lib'
import { Thumb } from './App'

export function ArrangeGrid({
  items,
  urls,
  onReorder,
  onRemove,
  onOpen,
}: {
  items: Painting[]
  urls: Record<string, string>
  onReorder: (ordered: Painting[]) => void
  onRemove: (p: Painting) => void
  onOpen: (p: Painting) => void
}) {
  const [order, setOrder] = useState(items)
  const [active, setActive] = useState<Painting | null>(null)
  useEffect(() => setOrder(items), [items])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const onStart = (e: DragStartEvent) => setActive(order.find((p) => p.id === e.active.id) || null)
  const onEnd = (e: DragEndEvent) => {
    setActive(null)
    const { active, over } = e
    if (!over || active.id === over.id) return
    const from = order.findIndex((p) => p.id === active.id)
    const to = order.findIndex((p) => p.id === over.id)
    const next = arrayMove(order, from, to)
    setOrder(next)
    onReorder(next)
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => setActive(null)}>
      <SortableContext items={order.map((p) => p.id)} strategy={rectSortingStrategy}>
        <div className="arrange-grid">
          {order.map((p, i) => (
            <SortableTile key={p.id} p={p} i={i} urls={urls} onRemove={onRemove} onOpen={onOpen} />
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
  )
}

function SortableTile({
  p,
  i,
  urls,
  onRemove,
  onOpen,
}: {
  p: Painting
  i: number
  urls: Record<string, string>
  onRemove: (p: Painting) => void
  onOpen: (p: Painting) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: p.id })
  return (
    <div
      ref={setNodeRef}
      className={`arr-tile ${isDragging ? 'dragging' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
    >
      <span className="arr-num">{i + 1}</span>
      <div className="arr-img" onDoubleClick={() => onOpen(p)}>
        <Thumb p={p} urls={urls} />
      </div>
      <button
        className="arr-x"
        title="Take off style board"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => onRemove(p)}
      >
        ×
      </button>
    </div>
  )
}
