import type { DiscoveredModel } from './ipc-channels'

const versionOrder = new Intl.Collator('en', { numeric: true })
const snapshotDate = /(?:^|[-_.:])(20\d{2})-?(\d{2})-?(\d{2})(?=$|[-_.:])/u

function versionOf(id: string) {
  // 只比较系列的版本号，参数量（如 70B）和量化格式不代表发布顺序。
  const name = id.slice(id.lastIndexOf('/') + 1)
  const match = /^([^\d]+?)[-_.:]?v?(\d{1,2}(?:[.-]\d{1,2})*)(?![\d.bmk])/iu.exec(name)
  if (!match) return null
  const namespace = id.slice(0, id.length - name.length)
  return { family: (namespace + match[1]).toLowerCase(), version: match[2].replaceAll('-', '.') }
}

export function newestModelSuggestions(models: DiscoveredModel[]): DiscoveredModel[] {
  const dated: { model: DiscoveredModel, time: number, release: ReturnType<typeof versionOf> }[] = []
  const undated: DiscoveredModel[] = []
  const families = new Map<string, { model: DiscoveredModel, version: string }[]>()
  for (const model of models) {
    const date = snapshotDate.exec(model.value)
    const time = model.createdAt ?? (date ? Date.parse(`${date[1]}-${date[2]}-${date[3]}T00:00:00Z`) : NaN)
    if (Number.isFinite(time)) {
      dated.push({ model, time, release: versionOf(model.value) })
      continue
    }
    undated.push(model)
    const release = versionOf(model.value)
    if (!release) continue
    const group = families.get(release.family) ?? []
    group.push({ model, version: release.version })
    families.set(release.family, group)
  }

  // 同系列占用原有位置。两个无日期、不同系列的模型保留端点给出的先后。
  const replacements = new Map<DiscoveredModel, DiscoveredModel>()
  for (const group of families.values()) {
    const sorted = [...group].sort((a, b) => versionOrder.compare(b.version, a.version))
    group.forEach(({ model }, index) => replacements.set(model, sorted[index].model))
  }
  dated.sort((a, b) => b.time - a.time)
  // 网关有时只给快照日期：较新版本的无日期别名仍排在同系列的旧快照之前。
  const buckets = Array.from({ length: dated.length + 1 }, () => [] as DiscoveredModel[])
  for (const item of undated) {
    const model = replacements.get(item) ?? item
    const release = versionOf(model.value)
    const before = release ? dated.findIndex(entry => {
      if (entry.release?.family !== release.family) return false
      const ownSnapshot = entry.model.value.startsWith(model.value + '-') && snapshotDate.test(entry.model.value.slice(model.value.length))
      return ownSnapshot || versionOrder.compare(release.version, entry.release.version) > 0
    }) : -1
    buckets[before < 0 ? dated.length : before].push(model)
  }
  return dated.flatMap((entry, index) => [...buckets[index], entry.model]).concat(buckets[dated.length])
}
