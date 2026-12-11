export type UsageSource = 'mcp-server' | 'mcp-client' | 'acp'
export type UsageOutcome = 'success' | 'failure' | 'cancelled'
export type UsagePeriod = 'today' | 'week' | 'month' | 'all'
export type UsageProtocol = 'MCP' | 'ACP'

export interface UsageQuery {
  period: UsagePeriod
  protocol?: UsageProtocol
  beforeId?: number
}

export interface UsageEntry {
  id: number
  finishedAt: number
  source: UsageSource
  operation: string
  outcome: UsageOutcome
  durationMs: number
}

export interface UsageTotals {
  success: number
  failure: number
  cancelled: number
}

export interface UsageReport {
  totals: Record<UsageProtocol, UsageTotals>
  entries: UsageEntry[]
  hasMore: boolean
}
