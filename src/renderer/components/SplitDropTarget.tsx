import { useState, type DragEvent } from 'react'
import { Columns2, Rows2 } from 'lucide-react'
import { SESSION_DRAG_TYPE, nearestSplitEdge, type SplitEdge } from '../split-drop'
import './operations.css'

const positions: Record<SplitEdge, string> = { left: '左侧', right: '右侧', top: '上方', bottom: '下方' }

export function SplitDropTarget({ draggedSessionId, sameSession, onDrop }: {
  draggedSessionId: string
  sameSession: boolean
  onDrop: (edge: SplitEdge) => void
}) {
  const [edge, setEdge] = useState<SplitEdge | null>(null)

  function accept(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes(SESSION_DRAG_TYPE)) return null
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    return nearestSplitEdge(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY)
  }

  function preview(event: DragEvent<HTMLDivElement>) {
    setEdge(accept(event))
  }

  return <div className="split-drop-target" data-active={edge ? 'true' : undefined} aria-hidden="true"
    onDragEnter={preview} onDragOver={preview} onDragLeave={() => setEdge(null)}
    onDrop={event => {
      const placement = accept(event)
      setEdge(null)
      if (placement && event.dataTransfer.getData(SESSION_DRAG_TYPE) === draggedSessionId) onDrop(placement)
    }}>
    {edge && <div className="split-drop-preview" data-edge={edge}>
      <span className="split-drop-label">
        {edge === 'left' || edge === 'right' ? <Columns2 size={16} /> : <Rows2 size={16} />}
        {positions[edge]}{sameSession ? '新建会话' : '分屏'}
      </span>
    </div>}
  </div>
}
