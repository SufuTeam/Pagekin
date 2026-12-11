import type { WritingLanguage } from './writing-language'

export const PROJECT_OVERVIEW_STAGE_IDS = [
  'configuration',
  'architecture',
  'blueprint',
  'drafting',
  'review',
  'finalization',
] as const

export type ProjectOverviewStageId = typeof PROJECT_OVERVIEW_STAGE_IDS[number]
export type ProjectOverviewStageStatus = 'unknown' | 'not-started' | 'in-progress' | 'completed'

export interface ProjectOverviewStage {
  id: ProjectOverviewStageId
  status: ProjectOverviewStageStatus
  count: number
}

export interface DraftActivityDay {
  day: string
  versions: number
  firstChapters: number
}

export interface ModelActivityDay {
  day: string
  modelId: string
  name: string
  calls: number
  succeeded: number
  cancelled: number
  reported: number
  tokens: number
}

export interface ProjectActivity {
  writingLanguage: WritingLanguage
  unfinalizedChapters: number[]
  drafts: DraftActivityDay[]
  models: ModelActivityDay[]
}

export interface ReadyProjectOverview {
  state: 'ready'
  projectId: string
  revision: string
  name: string
  totalWords: number
  characters: number
  finalizedChapters: number
  stages: readonly ProjectOverviewStage[]
  setupReady?: boolean
  plannedChapters?: number
  excerpt?: string
  activity?: ProjectActivity
}

export type ProjectOverview = ReadyProjectOverview | { state: 'unavailable' }

export interface ProjectPeekCapability {
  capabilityId: string
  projectId: string
}
