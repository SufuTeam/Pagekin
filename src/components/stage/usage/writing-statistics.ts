import type { ModelActivityDay } from '../../../shared/project-overview'
import type { UsagePeriod } from '../../../shared/protocol-usage'
import type { WritingLanguage } from '../../../shared/writing-language'
import type { StatisticsBook } from './use-statistics-books'

const DAY = 86_400_000
// Civil dates from SQLite are already in local time. UTC arithmetic keeps the bins equally spaced across DST.
const dayString = (time: number) => new Date(time).toISOString().slice(0, 10)
const dayTime = (day: string) => Date.parse(day + 'T00:00:00Z')
export const startedChapters = (book: StatisticsBook) => book.stages.find(stage => stage.id === 'drafting')?.count ?? 0
export const formatDay = (day: string, format: Intl.DateTimeFormat) => format.format(dayTime(day))

export function summarizeWriting(books: StatisticsBook[], period: UsagePeriod, now = new Date()) {
  const end = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const today = dayString(end)
  const start = period === 'all' ? '' : dayString(end - (period === 'week' ? 6 : period === 'month' ? 29 : 0) * DAY)
  const inPeriod = (day: string) => day >= start && day <= today
  const days = new Map<string, number>()
  const models = new Map<string, ModelActivityDay>()
  const lengths = new Map<WritingLanguage, number>()
  let started = 0, finalized = 0, versions = 0, firstChapters = 0
  for (const book of books) {
    const language = book.activity.writingLanguage
    lengths.set(language, (lengths.get(language) ?? 0) + book.totalWords)
    started += startedChapters(book)
    finalized += book.finalizedChapters
    for (const row of book.activity.drafts) {
      if (!inPeriod(row.day)) continue
      days.set(row.day, (days.get(row.day) ?? 0) + row.versions)
      versions += row.versions
      firstChapters += row.firstChapters
    }
    for (const row of book.activity.models) {
      if (!inPeriod(row.day)) continue
      const entry = models.get(row.modelId)
      if (!entry) { models.set(row.modelId, { ...row }); continue }
      if (row.day >= entry.day) { entry.name = row.name; entry.day = row.day }
      entry.calls += row.calls
      entry.succeeded += row.succeeded
      entry.cancelled += row.cancelled
      entry.reported += row.reported
      entry.tokens += row.tokens
    }
  }
  const byModel = [...models.values()].sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
  const totals = { calls: 0, succeeded: 0, cancelled: 0, reported: 0, tokens: 0 }
  for (const row of byModel) {
    totals.calls += row.calls
    totals.succeeded += row.succeeded
    totals.cancelled += row.cancelled
    totals.reported += row.reported
    totals.tokens += row.tokens
  }
  const firstDay = start || [...days.keys()].sort()[0] || today
  const first = dayTime(firstDay)
  const length = Math.round((end - first) / DAY) + 1
  const width = Math.ceil(length / 30)
  const bins = Array.from({ length: Math.ceil(length / width) }, (_, index) => ({
    start: dayString(first + index * width * DAY),
    end: dayString(Math.min(end, first + ((index + 1) * width - 1) * DAY)),
    versions: 0,
  }))
  for (const [date, count] of days) bins[Math.floor((dayTime(date) - first) / (DAY * width))].versions += count
  return { lengths, started, finalized, versions, firstChapters, activeDays: days.size, bins, byModel, totals }
}
