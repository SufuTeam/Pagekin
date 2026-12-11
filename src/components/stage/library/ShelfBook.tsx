import { MoreHorizontal } from 'lucide-react'
import { useRef } from 'react'
import { useLocaleStore } from '../../../stores/locale-store'
import { Menu, type ContextMenuHandle, type MenuGroupSpec } from '../../ui/Menu'
import { containsHan } from '../../../i18n/app-errors'
import { coverTone } from './shelf-format'
import type { ShelfBook as Book } from './use-shelf-overview'
import { useBookCover } from './use-book-cover'

interface ShelfBookProps {
  book: Book
  selected: boolean
  kicker?: string
  figure?: string
  caption: string
  menu: readonly MenuGroupSpec[]
  onSelect: () => void
  onOpen: () => void
}

export default function ShelfBook({ book, selected, kicker, figure, caption, menu, onSelect, onOpen }: ShelfBookProps) {
  const text = useLocaleStore(s => s.text)
  const actions = useBookCover(book.path, book.projectId)
  const menuRef = useRef<ContextMenuHandle>(null)
  const coverRef = useRef<HTMLButtonElement>(null)
  const openMenuAt = (x: number, y: number) => menuRef.current?.openAt(x, y, coverRef.current)
  const coverGroup: MenuGroupSpec = { id: 'cover', items: [
    { id: 'choose-cover', label: actions.chooseLabel, onSelect: actions.choose, disabled: actions.disabled },
    ...(actions.cover ? [{ id: 'reset-cover', label: actions.resetLabel, onSelect: actions.reset, disabled: actions.disabled }] : []),
  ] }
  return (
    <li className="stage-book" data-tone={coverTone(book.name)} data-selected={selected || undefined}
      onContextMenu={event => {
        event.preventDefault()
        openMenuAt(event.clientX, event.clientY)
      }}
      onKeyDown={event => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
        event.preventDefault()
        const rect = event.currentTarget.getBoundingClientRect()
        openMenuAt(rect.left + 12, rect.top + 12)
      }}>
      <button
        ref={coverRef}
        type="button"
        className="stage-book-cover"
        aria-label={text(`预览《${book.name}》`, `Preview “${book.name}”`, `『${book.name}』をプレビュー`)}
        aria-pressed={selected}
        onClick={onSelect}
        onDoubleClick={onOpen}
      >
        {actions.cover ? <img className="stage-book-art" src={actions.cover} alt="" draggable={false} /> : <>
          {kicker && <span className="stage-book-kicker">{kicker}</span>}
          <span className="stage-book-title" data-script={containsHan(book.name) ? 'cjk' : 'latin'}>{book.name}</span>
        </>}
        {figure && <span className="stage-book-figure pi-num">{figure}</span>}
      </button>
      {actions.input}
      <div className="stage-book-foot">
        <div className="stage-book-caption">
          <span className="stage-book-name">{book.name}</span>
          <span className="stage-book-meta">{caption}</span>
        </div>
        <Menu
          contextRef={menuRef}
          label={text(`《${book.name}》更多操作`, `More for “${book.name}”`, `『${book.name}』のその他の操作`)}
          icon={<MoreHorizontal size={16} aria-hidden="true" />}
          align="end"
          groups={[coverGroup, ...menu]}
        />
      </div>
    </li>
  )
}
