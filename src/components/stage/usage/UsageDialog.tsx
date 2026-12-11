import { useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useLocaleStore } from '../../../stores/locale-store'
import type { UsagePeriod } from '../../../shared/protocol-usage'
import { pluralEn } from '../../../shared/plural-en'
import { draftUnitsText } from '../../../shared/draft-units'
import { Button } from '../../ui/Button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../ui/Dialog'
import { NativeSelect } from '../../ui/NativeSelect'
import { SegmentedControl } from '../../ui/SegmentedControl'
import ProtocolLog from './ProtocolLog'
import { useStatisticsBooks, type StatisticsBook } from './use-statistics-books'
import { formatDay, startedChapters, summarizeWriting } from './writing-statistics'

type Pane = 'writing' | 'models' | 'protocol'
type Summary = ReturnType<typeof summarizeWriting>

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="usage-card usage-metric"><dt>{label}</dt><dd>{value}</dd></div>
}

function DraftActivity({ data }: { data: Summary }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.interfaceLocale)
  const [selected, setSelected] = useState('')
  const { bins, versions, firstChapters, activeDays } = data
  const peak = Math.max(1, ...bins.map(bin => bin.versions))
  const chosen = bins.find(bin => bin.start === selected) ?? bins.filter(bin => bin.versions > 0).at(-1)
  const format = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC',
    ...(bins[0].start.slice(0, 4) !== bins[bins.length - 1].end.slice(0, 4) ? { year: 'numeric' } : {}) })
  const label = (bin: Summary['bins'][number]) => {
    const date = bin.start === bin.end ? formatDay(bin.start, format) : `${formatDay(bin.start, format)} – ${formatDay(bin.end, format)}`
    return text(`${date} · ${bin.versions} 份稿本`, `${date} · ${bin.versions} draft ${pluralEn(bin.versions, 'version')}`, `${date} · 草稿版 ${bin.versions} 件`)
  }
  return <section className="usage-section">
    <h3>{text('稿本活动', 'Draft activity', '草稿の推移')}</h3>
    {versions > 0 ? <>
      <p>{text(`新增 ${versions.toLocaleString(locale)} 份稿本，其中 ${firstChapters.toLocaleString(locale)} 章首次成稿。共有 ${activeDays} 天新增稿本。`,
        `${versions.toLocaleString(locale)} draft ${pluralEn(versions, 'version')} across ${activeDays} active ${pluralEn(activeDays, 'day')}, including first drafts for ${firstChapters.toLocaleString(locale)} ${pluralEn(firstChapters, 'chapter')}.`,
        `${activeDays} 日間に草稿が ${versions.toLocaleString(locale)} 版追加され、うち ${firstChapters.toLocaleString(locale)} 章が初稿です。`)}</p>
      <figure className="usage-chart">
        <figcaption>{chosen && label(chosen)}</figcaption>
        <div className="usage-bars" role="group" aria-label={text('按日期查看稿本数', 'Draft versions by date', '日付ごとの草稿版数')}>
          {bins.map(bin => <button type="button" key={bin.start} aria-label={label(bin)} aria-pressed={chosen?.start === bin.start}
            title={label(bin)} onPointerEnter={() => setSelected(bin.start)} onFocus={() => setSelected(bin.start)} onClick={() => setSelected(bin.start)}>
            <span style={{ height: `${100 * bin.versions / peak}%` }} />
          </button>)}
        </div>
        <div className="usage-axis" aria-hidden="true"><span>{formatDay(bins[0].start, format)}</span>
          {bins.length > 1 && <span>{formatDay(bins[bins.length - 1].end, format)}</span>}</div>
      </figure>
    </> : <p>{text('这段时间没有新增稿本。', 'No new draft versions in this period.', 'この期間に追加された草稿版はありません。')}</p>}
    <p className="usage-note">{text('按保留稿本的创建日期统计，包含导入的稿本。同一版内的修改合并计算。', 'Counts retained draft versions by creation date, including imports. Edits within one version count together.', '保存されている草稿を作成日で集計します。読み込んだ草稿も含み、同じ版への編集はひとまとめにします。')}</p>
  </section>
}

function chapterRanges(chapters: number[], locale: string): string {
  const ranges: string[] = []
  for (let i = 0; i < chapters.length; i++) {
    const first = chapters[i]
    while (i + 1 < chapters.length && chapters[i + 1] === chapters[i] + 1) i++
    ranges.push(first === chapters[i] ? first.toLocaleString(locale) : `${first.toLocaleString(locale)}–${chapters[i].toLocaleString(locale)}`)
  }
  return ranges.join(locale === 'en-US' ? ', ' : '、')
}

function WritingOverview({ data, books }: { data: Summary; books: StatisticsBook[] }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.interfaceLocale)
  const n = (value: number) => value.toLocaleString(locale)
  const single = books.length === 1 ? books[0] : undefined
  return <>
    <section className="usage-section"><h3>{text('当前书稿', 'Current manuscripts', '現在の原稿')}</h3>
      <dl className="usage-figures">
        <Metric label={text('正文篇幅', 'Manuscript length', '本文の長さ')} value={[...data.lengths].map(([lang, count]) => draftUnitsText(count, lang, locale, n(count))).join(' · ')} />
        <Metric label={text('已起稿章节', 'Chapters drafted', '草稿のある章')} value={n(data.started)} />
        <Metric label={text('已定稿章节', 'Chapters finalized', '定稿済みの章')} value={n(data.finalized)} />
        <Metric label={text('已起稿待定稿', 'Drafted, awaiting final', '草稿あり・未定稿')} value={n(data.started - data.finalized)} />
      </dl>
    </section>
    <DraftActivity data={data} />
    <section className="usage-section"><h3>{text('作品进度', 'Book progress', '作品の進捗')}</h3>
      <div className="stage-usage-scroll"><table><thead><tr>{[text('作品', 'Book', '作品'), text('正文篇幅', 'Length', '本文の長さ'),
        text('已起稿', 'Drafted', '起稿済み'), text('已定稿', 'Finalized', '定稿済み'), text('计划章节', 'Chapter target', '予定章数')].map(s => <th key={s} scope="col">{s}</th>)}</tr></thead>
        <tbody>{books.map(book => <tr key={book.sourceKey}><th scope="row">{book.name}</th><td>{draftUnitsText(book.totalWords, book.activity.writingLanguage, locale, n(book.totalWords))}</td><td>{n(startedChapters(book))}</td>
          <td>{n(book.finalizedChapters)}</td><td>{book.plannedChapters ? n(book.plannedChapters) : '—'}</td></tr>)}</tbody>
      </table></div>
      {single && single.activity.unfinalizedChapters.length > 0 && <details className="usage-pending"><summary>{text('查看待定稿章号', 'Show chapters awaiting a final draft', '未定稿の章番号を表示')}</summary>
        <p>{chapterRanges(single.activity.unfinalizedChapters, locale)}</p></details>}
    </section>
  </>
}

function ModelUsage({ data }: { data: Summary }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.interfaceLocale)
  const n = (value: number) => value.toLocaleString(locale)
  const { totals, byModel } = data
  if (!totals.calls) return <p>{text('所选作品在这段时间没有模型调用记录。', 'No model calls recorded for these books in this period.', '選択した作品にはこの期間のモデル呼び出し履歴がありません。')}</p>
  return <>
    <dl className="usage-figures">
      <Metric label={text('模型调用', 'Model calls', 'モデル呼び出し')} value={n(totals.calls)} />
      <Metric label={text('成功', 'Succeeded', '成功')} value={n(totals.succeeded)} />
      <Metric label={text('失败', 'Failed', '失敗')} value={n(totals.calls - totals.succeeded - totals.cancelled)} />
      <Metric label={text('已取消', 'Cancelled', 'キャンセル')} value={n(totals.cancelled)} />
    </dl>
    <section className="usage-section"><h3>{text('模型明细', 'Usage by model', 'モデル別の利用状況')}</h3>
      <p>{totals.reported ? text(`已报告 ${n(totals.tokens)} Token，覆盖 ${n(totals.reported)} / ${n(totals.calls)} 次调用。`,
        `${n(totals.tokens)} ${pluralEn(totals.tokens, 'token')} reported across ${n(totals.reported)} of ${n(totals.calls)} ${pluralEn(totals.calls, 'call')}.`,
        `${n(totals.calls)} 回のうち ${n(totals.reported)} 回から、計 ${n(totals.tokens)} トークンが報告されました。`)
        : text('这些调用均未报告 Token 用量。', 'None of these calls reported token usage.', 'これらの呼び出しからトークン数は報告されていません。')}</p>
      <div className="stage-usage-scroll"><table><thead><tr>{[text('模型', 'Model', 'モデル'), text('调用次数', 'Calls', '回数'), text('成功', 'Succeeded', '成功'),
        text('失败', 'Failed', '失敗'), text('已取消', 'Cancelled', 'キャンセル'), text('已报告 Token', 'Reported tokens', '報告トークン数')].map(s => <th key={s} scope="col">{s}</th>)}</tr></thead>
        <tbody>{byModel.map(row => <tr key={row.modelId}><th scope="row">{row.name}</th><td>{n(row.calls)}</td><td>{n(row.succeeded)}</td><td>{n(row.calls - row.succeeded - row.cancelled)}</td><td>{n(row.cancelled)}</td>
          <td>{row.reported ? n(row.tokens) : text('未报告', 'Unreported', '未報告')}</td></tr>)}</tbody>
      </table></div>
    </section>
  </>
}

export default function UsageDialog({ library, onClose }: { library: boolean; onClose: () => void }) {
  const text = useLocaleStore(s => s.text)
  const [pane, setPane] = useState<Pane>('writing')
  const [period, setPeriod] = useState<UsagePeriod>('week')
  const [logRefresh, setLogRefresh] = useState(0)
  const shelf = useStatisticsBooks(library, pane !== 'protocol')
  const loading = shelf.completed < shelf.count
  const data = useMemo(() => pane === 'protocol' || loading || !shelf.books.length ? null : summarizeWriting(shelf.books, period),
    [shelf.books, period, pane, loading])
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="usage-dialog" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{text('使用统计', 'Usage statistics', '利用統計')}</DialogTitle></DialogHeader>
      <div className="usage-nav">
        <SegmentedControl<Pane> label={text('统计视图', 'Statistics view', '統計の表示')} value={pane} onChange={setPane} options={[
          { value: 'writing', label: text('写作概览', 'Writing overview', '執筆の概要') },
          { value: 'models', label: text('模型用量', 'Model usage', 'モデル利用量') },
          { value: 'protocol', label: text('协议日志', 'Protocol log', 'プロトコル履歴') },
        ]} />
      </div>
      <div className="usage-toolbar">
        {pane === 'protocol' ? <span>{text('这台设备', 'This device', 'この端末')}</span> :
          <label>{text('作品范围', 'Books', '対象作品')}<NativeSelect value={shelf.selection} onChange={e => shelf.select(e.target.value)}>
            <option value="">{text('整个书架', 'Entire bookshelf', '本棚全体')}</option>
            {shelf.sources.map(source => <option key={source.key} value={source.key}>{source.name}</option>)}</NativeSelect></label>}
        <label>{text('统计周期', 'Period', '集計期間')}<NativeSelect value={period} onChange={e => setPeriod(e.target.value as UsagePeriod)}>
          <option value="today">{text('今天', 'Today', '今日')}</option><option value="week">{text('近 7 天', 'Last 7 days', '過去7日間')}</option>
          <option value="month">{text('近 30 天', 'Last 30 days', '過去30日間')}</option><option value="all">{text('全部时间', 'All time', '全期間')}</option>
        </NativeSelect></label>
        <Button type="button" variant="secondary" size="sm" onClick={() => pane === 'protocol' ? setLogRefresh(v => v + 1) : shelf.refresh()}>
          <RefreshCw size={14} />{text('刷新', 'Refresh', '更新')}</Button>
      </div>
      <div className="pi-dialog-body usage-body" key={pane}>
        {pane === 'protocol' ? <ProtocolLog period={period} refresh={logRefresh} />
          : shelf.listing ? <p role="status">{text('正在读取书架…', 'Loading the bookshelf…', '本棚を読み込み中…')}</p>
          : !shelf.count ? <p>{text('书架还是空的。新建或打开作品后，就能查看写作和模型记录。', 'Create or open a book to see its writing activity and model usage.', '作品を作成するか開くと、執筆状況とモデル利用量を確認できます。')}</p>
          : loading ? <p role="status">{text(`正在读取作品 ${shelf.completed} / ${shelf.count}…`, `Reading books ${shelf.completed} / ${shelf.count}…`, `作品を読み込み中 ${shelf.completed} / ${shelf.count}…`)}</p>
          : <>
            {shelf.books.length < shelf.count && <p role="status">{text(`已读取 ${shelf.books.length} / ${shelf.count} 部作品。其余作品暂时无法读取，可刷新重试。`,
              `Read ${shelf.books.length} of ${shelf.count} books. Refresh to retry unavailable books.`,
              `${shelf.count} 作品のうち ${shelf.books.length} 作品を読み込みました。残りは更新して再試行できます。`)}</p>}
            {data && (pane === 'writing' ? <WritingOverview data={data} books={shelf.books} /> : <ModelUsage data={data} />)}
          </>}
      </div>
    </DialogContent>
  </Dialog>
}
