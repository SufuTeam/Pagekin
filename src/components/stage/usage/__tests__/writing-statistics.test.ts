import { describe, expect, it } from 'vitest'
import type { StatisticsBook } from '../use-statistics-books'
import { summarizeWriting } from '../writing-statistics'

const first: StatisticsBook = {
  sourceKey: 'one', state: 'ready', projectId: 'one', revision: '1', name: 'First', totalWords: 200, characters: 0,
  finalizedChapters: 1, stages: [{ id: 'drafting', status: 'in-progress', count: 2 }],
  activity: { writingLanguage: 'zh-CN', unfinalizedChapters: [2], drafts: [
    { day: '2024-01-31', versions: 3, firstChapters: 2 }, { day: '2024-02-01', versions: 1, firstChapters: 0 },
  ], models: [{ day: '2024-01-31', modelId: 'A', name: 'Model', calls: 2, succeeded: 1, cancelled: 1, reported: 0, tokens: 0 }] },
}
const second: StatisticsBook = { ...first, sourceKey: 'two', projectId: 'two', totalWords: 50, finalizedChapters: 0,
  stages: [{ id: 'drafting', status: 'in-progress', count: 1 }], activity: { writingLanguage: 'en-US', unfinalizedChapters: [1],
    drafts: [{ day: '2024-02-01', versions: 2, firstChapters: 1 }, { day: '2025-02-01', versions: 1, firstChapters: 0 }],
    models: [{ day: '2024-02-01', modelId: 'A', name: 'Renamed', calls: 3, succeeded: 2, cancelled: 0, reported: 1, tokens: 90 }] } }
const now = new Date(2024, 1, 1, 12)

describe('writing and model statistics', () => {
  it('counts distinct active days across books and filters activity independently of the manuscript totals', () => {
    const result = summarizeWriting([first, second], 'week', now)
    expect(result).toMatchObject({ started: 3, finalized: 1, activeDays: 2, versions: 6, firstChapters: 3 })
    expect(Object.fromEntries(result.lengths)).toEqual({ 'zh-CN': 200, 'en-US': 50 })
    expect(result.bins.map(bin => bin.versions)).toEqual([0, 0, 0, 0, 0, 3, 3])
    expect(result.totals).toEqual({ calls: 5, succeeded: 3, cancelled: 1, reported: 1, tokens: 90 })
    expect(result.byModel.map(row => row.name)).toEqual(['Renamed'])
    expect(summarizeWriting([first, second], 'today', now)).toMatchObject({ activeDays: 1, versions: 3, firstChapters: 1 })
    expect(summarizeWriting([first], 'today', now).totals.calls).toBe(0)
  })
  it('keeps long histories within 30 chart bins and distinguishes no activity from unreadable books', () => {
    const result = summarizeWriting([first, second], 'all', new Date(2026, 11, 6))
    expect(result.bins.length).toBeLessThanOrEqual(30)
    expect(result.bins.reduce((n, b) => n + b.versions, 0)).toBe(7)
    expect(summarizeWriting([], 'all', now).bins).toEqual([{ start: '2024-02-01', end: '2024-02-01', versions: 0 }])
  })
})
