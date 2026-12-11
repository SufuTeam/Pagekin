import { useEffect, useRef, useState } from 'react'
import { ipc } from '../../../services/ipc-client'
import { BOOK_COVER_HEIGHT, BOOK_COVER_WIDTH, isBookCover } from '../../../shared/book-cover'
import { globalEventBus } from '../../../shared/event-bus'
import { sameProjectPathKey } from '../../../shared/project-session-context'
import { useLocaleStore } from '../../../stores/locale-store'
import { toast } from '../../ui/Toast'

const MAX_SOURCE_BYTES = 20 * 1024 * 1024

async function makeCover(file: File): Promise<string> {
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = BOOK_COVER_WIDTH
    canvas.height = BOOK_COVER_HEIGHT
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('Canvas unavailable')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const scale = Math.max(canvas.width / image.width, canvas.height / image.height)
    const width = image.width * scale
    const height = image.height * scale
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
    const cover = canvas.toDataURL('image/jpeg', 0.86)
    if (!isBookCover(cover)) throw new Error('Invalid cover')
    return cover
  } finally {
    image.close()
  }
}

export function useBookCover(projectPath: string, projectId: string | undefined) {
  const text = useLocaleStore(s => s.text)
  const inputRef = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [cover, setCover] = useState<string | null>(null)

  useEffect(() => {
    if (!projectId) return
    let ignoreRead = false
    const off = globalEventBus.on('BOOK_COVER_CHANGED', event => {
      if (event.projectId !== projectId || !sameProjectPathKey(event.projectPath, projectPath)) return
      ignoreRead = true
      setCover(event.cover)
    })
    void ipc.invoke('project:read-book-cover', projectPath, projectId).then(value => {
      if (!ignoreRead) setCover(isBookCover(value) ? value : null)
    }).catch(() => { if (!ignoreRead) setCover(null) })
    return () => { ignoreRead = true; off() }
  }, [projectId, projectPath])

  const save = async (file: File | null) => {
    if (saving.current || !projectId) return
    if (file && file.size > MAX_SOURCE_BYTES) {
      toast.error(text('请选择 20 MB 以内的封面图片。', 'Choose a cover image up to 20 MB.', '20 MB 以下の表紙画像を選んでください。'))
      return
    }
    saving.current = true
    setBusy(true)
    try {
      let image: string | null = null
      if (file) {
        try {
          image = await makeCover(file)
        } catch {
          toast.error(text('读不到这张图片，请选择 JPG、PNG 或 WebP 图片。', 'Choose a readable JPG, PNG, or WebP image.', '読み込める JPG、PNG、WebP の画像を選んでください。'))
          return
        }
      }
      await ipc.invoke('project:set-book-cover', projectPath, projectId, image)
      globalEventBus.emit('BOOK_COVER_CHANGED', { projectPath, projectId, cover: image })
    } catch {
      toast.error(text('封面保存失败。请确认作品文件夹可以写入，再试一次。', 'Could not save the cover. Check that the book folder is writable and try again.', '表紙を保存できませんでした。作品フォルダに書き込めることを確認してください。'))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const chooseLabel = cover ? text('更换封面…', 'Change cover…', '表紙を変更…') : text('设置封面…', 'Set cover…', '表紙を設定…')
  const resetLabel = text('恢复默认封面', 'Restore default cover', '既定の表紙に戻す')
  const input = <input ref={inputRef} type="file" hidden accept="image/jpeg,image/png,image/webp" aria-label={chooseLabel}
    onChange={event => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file) void save(file)
    }} />
  return { cover, input, chooseLabel, resetLabel, disabled: busy || !projectId, choose: () => inputRef.current?.click(), reset: () => { void save(null) } }
}
