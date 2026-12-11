import { ignoreFailureSync } from '../../../shared/ignore-failure'
import { useEffect, useRef, useState } from 'react'

import { ipc } from '../../../services/ipc-client'
import { globalEventBus } from '../../../shared/event-bus'
import type { ProjectOverview } from '../../../shared/project-overview'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import { sameProjectPathKey, sameProjectSessionContext } from '../../../shared/project-session-context'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'
import { confirmRemoveRecentProject } from '../../project-delete-action'

export type ShelfOverview = { state: 'loading' | 'empty' } | ProjectOverview

export interface ShelfBook {
  id: string
  projectId?: string
  name: string
  path: string
  updatedAt: string
  current: boolean
  onPreview: () => void
  onOpen: () => void
  onRemove: () => void
}

const EMPTY_OVERVIEW: ShelfOverview = { state: 'empty' }

export function useShelfOverview() {
  const currentProject = useProjectStore(state => state.currentProject)
  const recentProjects = useProjectStore(state => state.recentProjects)
  const currentKey = currentProject
    ? `${currentProject.id}\0${currentProject.path}\0${currentProject.sessionLease ?? ''}`
    : ''
  const currentSession = captureProjectSession(currentProject)
  const [selection, setSelection] = useState<{
    currentKey: string
    itemId: string
    requestKey: string
  } | null>(null)
  const [currentResult, setCurrentResult] = useState<{ requestKey: string; overview: ProjectOverview } | null>(null)
  const [previewResult, setPreviewResult] = useState<{ requestKey: string; overview: ProjectOverview } | null>(null)
  const currentReads = useRef(new LatestRequestGate())
  const previewReads = useRef(new LatestRequestGate())

  useEffect(() => {
    ignoreFailureSync('shelf overview cache cleanup failed', () => {
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const key = localStorage.key(index)
        if (key?.startsWith('vela:overview:')) localStorage.removeItem(key)
      }
    })
  }, [])

  useEffect(() => {
    const reads = currentReads.current
    if (!currentKey) return
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session) return
    const requestKey = `current:${currentKey}`
    const load = () => {
      if (!isProjectSessionCurrent(session)) return
      const requestId = reads.begin()
      const isCurrent = () => reads.isLatest(requestId) && isProjectSessionCurrent(session)
      void ipc.invokeWithProjectSession(session, 'project:overview-current').then(result => {
        if (isCurrent()) setCurrentResult({ requestKey, overview: result })
      }).catch(() => {
        if (isCurrent()) setCurrentResult({ requestKey, overview: { state: 'unavailable' } })
      })
    }
    load()
    const offResources = globalEventBus.on('REFRESH_RESOURCE', ({ projectSession, resources }) => {
      if (!sameProjectSessionContext(projectSession, session)) return
      if (resources.some(resource => resource === 'drafts' || resource === 'blueprints' || resource === 'all')) load()
    })
    const offFinalize = globalEventBus.on('FINALIZE_COMPLETE', ({ projectSession }) => {
      if (sameProjectSessionContext(projectSession, session)) load()
    })
    return () => { offResources(); offFinalize(); reads.begin() }
  }, [currentKey])

  const activeSelection = selection?.currentKey === currentKey
    && recentProjects.some(project => (project.previewCapabilityId ?? project.path) === selection.itemId) ? selection : null
  const requestKey = activeSelection?.requestKey ?? (currentKey ? `current:${currentKey}` : '')
  const result = activeSelection ? previewResult : currentResult
  const overview: ShelfOverview = result?.requestKey === requestKey
    ? result.overview
    : activeSelection || currentSession
      ? { state: 'loading' }
      : currentProject
        ? { state: 'unavailable' }
        : EMPTY_OVERVIEW

  const preview = (project: (typeof recentProjects)[number]) => {
    const itemId = project.previewCapabilityId ?? project.path
    if (activeSelection?.itemId === itemId) {
      void useProjectStore.getState().openProject(project.path)
      return
    }

    const requestId = previewReads.current.begin()
    const requestKey = `preview:${itemId}`
    setSelection({ currentKey, itemId, requestKey })
    if (!project.previewCapabilityId) {
      setPreviewResult({ requestKey, overview: { state: 'unavailable' } })
      return
    }
    void ipc.invoke('project:peek-overview', project.previewCapabilityId).then((result: ProjectOverview) => {
      if (previewReads.current.isLatest(requestId)) setPreviewResult({ requestKey, overview: result })
    }).catch(() => {
      if (previewReads.current.isLatest(requestId)) setPreviewResult({ requestKey, overview: { state: 'unavailable' } })
    })
  }

  return {
    overview,
    selectedId: activeSelection?.itemId ?? null,
    clearSelection: () => setSelection(null),
    recentProjects: recentProjects.map((project): ShelfBook => ({
      id: project.previewCapabilityId ?? project.path,
      projectId: project.projectId ?? (currentProject && sameProjectPathKey(currentProject.path, project.path) ? currentProject.id : undefined),
      name: project.name,
      path: project.path,
      updatedAt: project.updatedAt,
      current: Boolean(currentProject && sameProjectPathKey(currentProject.path, project.path)),
      onPreview: () => preview(project),
      onOpen: () => { void useProjectStore.getState().openProject(project.path) },
      onRemove: () => { void confirmRemoveRecentProject(project) },
    })),
    hasCurrentProject: currentProject !== null && !activeSelection,
    deletableCurrentProject: currentProject && !activeSelection ? { name: currentProject.name, path: currentProject.path } : null,
  }
}
