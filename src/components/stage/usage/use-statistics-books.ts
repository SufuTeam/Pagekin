import { useEffect, useMemo, useState } from 'react'
import { ipc } from '../../../services/ipc-client'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import type { ProjectActivity, ReadyProjectOverview } from '../../../shared/project-overview'
import { projectPathKey, projectSessionContextFromProject } from '../../../shared/project-session-context'
import { useProjectStore } from '../../../stores/project-store'

export type StatisticsBook = ReadyProjectOverview & { activity: ProjectActivity; sourceKey: string }
const EMPTY_BOOKS: StatisticsBook[] = []
interface BookSource {
  key: string
  name: string
  capability?: string
  session?: ProjectSessionContext
}

async function readBook(source: BookSource): Promise<StatisticsBook | null> {
  if (!source.session && !source.capability) return null
  try {
    const book = source.session
      ? await ipc.invokeWithProjectSession(source.session, 'project:statistics-current')
      : await ipc.invoke('project:peek-overview', source.capability!, 'statistics')
    return book?.state === 'ready' && book.activity
      ? { ...book, name: book.name || source.name, activity: book.activity, sourceKey: source.key } : null
  } catch { return null }
}

export function useStatisticsBooks(library: boolean, enabled: boolean) {
  const project = useProjectStore(s => s.currentProject)
  const recent = useProjectStore(s => s.recentProjects)
  const listed = useProjectStore(s => s.recentProjectsLoaded)
  const sources = useMemo(() => {
    const indexed = new Map<string, BookSource>()
    const session = projectSessionContextFromProject(project)
    const currentKey = projectPathKey(project?.path)
    if (project && currentKey && session) indexed.set(currentKey, { key: currentKey, name: project.name, session })
    for (const book of recent) {
      const key = projectPathKey(book.path)
      if (key && !indexed.has(key)) indexed.set(key, { key, name: book.name, capability: book.previewCapabilityId })
    }
    return [...indexed.values()]
  }, [project, recent])
  const [chosen, select] = useState(() => library ? '' : projectPathKey(project?.path) ?? '')
  const selection = sources.some(s => s.key === chosen) ? chosen : ''
  const targets = useMemo(() => selection ? sources.filter(s => s.key === selection) : sources, [sources, selection])
  const [cache, setCache] = useState(() => new WeakMap<BookSource, Promise<StatisticsBook | null>>())
  const [read, setRead] = useState<{ targets: BookSource[]; cache: typeof cache; books: StatisticsBook[]; completed: number } | null>(null)
  useEffect(() => {
    if (!enabled || !targets.length) return
    let active = true
    const collect = async () => {
      const books: StatisticsBook[] = []
      // Unopened books use isolated SQLite snapshots. Read one at a time and reuse each result while this window is open.
      for (const [index, book] of targets.entries()) {
        let request = cache.get(book)
        if (!request) { request = readBook(book); cache.set(book, request) }
        const result = await request
        if (!active) return
        if (result) books.push(result)
        setRead({ targets, cache, books: [...books], completed: index + 1 })
      }
    }
    void collect()
    return () => { active = false }
  }, [enabled, targets, cache])
  const current = read?.targets === targets && read.cache === cache ? read : null
  const refresh = () => {
    // Reissue preview capabilities for books whose folders have become available since startup.
    void useProjectStore.getState().loadRecentProjects().catch(() => setCache(new WeakMap()))
  }
  return { sources, selection, select, count: targets.length, listing: !listed && !sources.length,
    completed: current?.completed ?? 0, books: current?.books ?? EMPTY_BOOKS, refresh }
}
