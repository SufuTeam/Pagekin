import { useEffect, useState, type ReactNode } from 'react'
import { Cloud, Download, FolderOpen, RefreshCw, Upload } from 'lucide-react'
import { ipc } from '../../services/ipc-client'
import type { ExternalFileGrant, OneDriveBackupVersion, OneDriveBackupView } from '../../shared/ipc-channels'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'
import { Label } from '../ui/Label'

interface Props {
  busy: boolean
  canBackup: boolean
  feedback: ReactNode
  run: (action: () => Promise<void>) => Promise<void>
  backup: (root: string) => Promise<OneDriveBackupVersion | null>
  restore: (archive: ExternalFileGrant, title: string) => Promise<void>
}

export default function OneDriveBackupSection({ busy, canBackup, feedback, run, backup, restore }: Props) {
  const text = useLocaleStore(state => state.text)
  const [view, setView] = useState<OneDriveBackupView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const versions = view?.versions ?? []
  const selected = versions.find(version => version.id === selectedId) ?? versions[0]
  const root = view?.available ? view.root : null
  const disabled = busy || loading

  useEffect(() => {
    let active = true
    ipc.invoke('onedrive:view').then(result => { if (active) setView(result) })
      .catch(() => { if (active) setLoadFailed(true) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const choose = () => run(async () => {
    const result = await ipc.invoke('onedrive:choose-folder')
    if (result) {
      setView(result)
      setLoadFailed(false)
      setSelectedId('')
    }
  })

  const refresh = () => run(async () => {
    setView(await ipc.invoke('onedrive:view'))
    setLoadFailed(false)
  })

  const save = () => run(async () => {
    if (!root) return
    const version = await backup(root)
    if (version) {
      setView(current => current && { ...current, versions: [version, ...current.versions.filter(entry => entry.id !== version.id)] })
      setSelectedId(version.id)
    }
  })

  const recover = () => run(async () => {
    if (!root || !selected) return
    const archive = await ipc.invoke('onedrive:select-version', root, selected.id)
    await restore(archive, selected.title)
  })

  return <section aria-labelledby="backup-onedrive-heading" className="space-y-3 rounded-lg border border-[var(--color-border)] p-4">
    <h3 id="backup-onedrive-heading" className="flex items-center gap-2 text-sm font-semibold"><Cloud size={16} aria-hidden />OneDrive</h3>
    <p className="text-xs text-[var(--color-text-muted)]">{text('每次备份都会在同步文件夹的 Pagekin/Backups 中保留一个版本，由 OneDrive 同步到云端。', 'Each backup adds a version to Pagekin/Backups in your sync folder. OneDrive syncs it to the cloud.', 'バックアップごとに同期フォルダーの Pagekin/Backups に新しい版を保存し、OneDrive がクラウドに同期します。')}</p>
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-all text-xs text-[var(--color-text-secondary)]">
        {loading ? text('正在查找 OneDrive…', 'Looking for OneDrive…', 'OneDrive を探しています…')
          : loadFailed ? text('无法读取备份目录。请刷新或重新选择同步文件夹。', 'Could not read the backup folder. Refresh or choose your sync folder again.', 'バックアップ先を読み込めません。一覧を更新するか、同期フォルダーを選び直してください。')
          : root || (view?.root
            ? text(`同步文件夹暂时不可用：${view.root}`, `Sync folder unavailable: ${view.root}`, `同期フォルダーが利用できません：${view.root}`)
            : text('请选择这台电脑上的 OneDrive 同步文件夹。', 'Choose the OneDrive sync folder on this computer.', 'このコンピューターの OneDrive 同期フォルダーを選んでください。'))}
      </span>
      <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => void choose()}><FolderOpen size={14} />{root ? text('更改同步文件夹', 'Change sync folder', '同期フォルダーを変更') : text('选择同步文件夹', 'Choose sync folder', '同期フォルダーを選択')}</Button>
      <Button type="button" variant="text" size="sm" disabled={disabled} onClick={() => void refresh()}><RefreshCw size={14} />{text('刷新备份列表', 'Refresh backups', 'バックアップ一覧を更新')}</Button>
    </div>
    {root && (versions.length ? <div className="space-y-1">
      <Label htmlFor="onedrive-version">{text('备份版本', 'Backup version', 'バックアップの版')}</Label>
      <select id="onedrive-version" className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1.5 text-sm" disabled={disabled} value={selected?.id} onChange={event => setSelectedId(event.target.value)}>
        {versions.map(version => <option key={version.id} value={version.id}>{version.title} · {new Date(version.createdAt).toLocaleString(currentInterfaceLocale())}</option>)}
      </select>
    </div> : <p className="text-xs text-[var(--color-text-muted)]">{text('这个文件夹里还没有书童备份。', 'No Pagekin backups in this folder yet.', 'このフォルダーにはまだ書童のバックアップがありません。')}</p>)}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="primary" size="sm" disabled={disabled || !root || !canBackup} onClick={() => void save()}><Upload size={14} />{text('备份到 OneDrive', 'Back up to OneDrive', 'OneDrive にバックアップ')}</Button>
      <Button type="button" variant="secondary" size="sm" disabled={disabled || !root || !selected} onClick={() => void recover()}><Download size={14} />{text('从 OneDrive 恢复副本', 'Restore a copy from OneDrive', 'OneDrive からコピーを復元')}</Button>
    </div>
    {feedback}
  </section>
}
