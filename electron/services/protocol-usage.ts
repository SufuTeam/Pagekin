import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import type { UsageEntry, UsageOutcome, UsagePeriod, UsageProtocol, UsageQuery, UsageReport, UsageSource } from '../../src/shared/protocol-usage'
import { getGlobalDataRoot } from './app-data-locator'

const require = createRequire(import.meta.url)
const databasePath = (root: string) => path.join(root, 'logs', 'protocol-usage.sqlite3')
const PAGE_SIZE = 25
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS protocol_calls (
    id INTEGER PRIMARY KEY, finishedAt INTEGER NOT NULL,
    source TEXT NOT NULL, operation TEXT NOT NULL,
    outcome TEXT NOT NULL, durationMs INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS protocol_calls_finished ON protocol_calls(finishedAt);
`

function open(file: string, readonly: boolean) {
  const Database = require('better-sqlite3') as typeof import('better-sqlite3')
  return new Database(file, { readonly, fileMustExist: readonly, timeout: 1500 })
}

/** Only the caller's operation identifier is accepted here. Arguments, responses and raw errors stay out of the log. */
export function startProtocolCall(source: UsageSource, operation: string, root: () => string = getGlobalDataRoot) {
  const started = performance.now()
  return (outcome: UsageOutcome) => {
    const duration = Math.max(0, Math.round(performance.now() - started))
    try {
      const file = databasePath(root())
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const db = open(file, false)
      try {
        db.transaction(() => {
          db.exec(SCHEMA)
          db.prepare('INSERT INTO protocol_calls (finishedAt, source, operation, outcome, durationMs) VALUES (?,?,?,?,?)')
            .run(Date.now(), source, operation, outcome, duration)
        }).immediate()
      } finally { db.close() }
    } catch {
      // The stdio MCP server reserves stdout for JSON-RPC, and logging must never change a tool's result.
      console.warn('[Pagekin] Could not record protocol usage.')
    }
  }
}

function periodStart(period: UsagePeriod, now: number): number {
  if (period === 'all') return 0
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - (period === 'week' ? 6 : period === 'month' ? 29 : 0))
  return date.getTime()
}

export function readProtocolUsage(root: string, query: UsageQuery, now = Date.now()): UsageReport {
  if (!query || !['today', 'week', 'month', 'all'].includes(query.period)
    || (query.protocol !== undefined && query.protocol !== 'MCP' && query.protocol !== 'ACP')
    || (query.beforeId !== undefined && (!Number.isSafeInteger(query.beforeId) || query.beforeId <= 0))) {
    throw new Error('INVALID_USAGE_QUERY')
  }
  const report: UsageReport = {
    totals: { MCP: { success: 0, failure: 0, cancelled: 0 }, ACP: { success: 0, failure: 0, cancelled: 0 } },
    entries: [], hasMore: false,
  }
  const file = databasePath(root)
  if (!fs.existsSync(file)) return report
  const db = open(file, true)
  const start = periodStart(query.period, now)
  try {
    return db.transaction(() => {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='protocol_calls'").get()) return report
      const groups = db.prepare(`SELECT CASE WHEN source = 'acp' THEN 'ACP' ELSE 'MCP' END AS protocol,
        outcome, COUNT(*) AS count FROM protocol_calls WHERE finishedAt BETWEEN ? AND ? GROUP BY protocol, outcome`)
        .all(start, now) as { protocol: UsageProtocol; outcome: UsageOutcome; count: number }[]
      for (const group of groups) report.totals[group.protocol][group.outcome] = group.count
      const filter = query.protocol === 'MCP' ? "AND source IN ('mcp-server','mcp-client')" : query.protocol === 'ACP' ? "AND source = 'acp'" : ''
      const rows = db.prepare(`SELECT id, finishedAt, source, operation, outcome, durationMs FROM protocol_calls
        WHERE finishedAt BETWEEN ? AND ? AND id < ? ${filter} ORDER BY id DESC LIMIT ?`)
        .all(start, now, query.beforeId ?? Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1) as UsageEntry[]
      report.entries = rows.slice(0, PAGE_SIZE)
      report.hasMore = rows.length > PAGE_SIZE
      return report
    })()
  } finally { db.close() }
}
