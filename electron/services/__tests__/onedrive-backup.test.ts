import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'
import { discoverOneDriveRoot, OneDriveBackups, oneDriveBackupDirectory } from '../onedrive-backup'

describe('OneDrive folder backups', () => {
  let fixture: string
  let sync: string
  let archive: string
  let store: OneDriveBackups
  let digest: string
  const verifySession = () => {}
  const reopen = () => new OneDriveBackups(path.join(fixture, 'device', 'location.json'), () => sync)

  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pkod-test-'))
    sync = path.join(fixture, 'OneDrive')
    fs.mkdirSync(sync)
    archive = path.join(fixture, 'staged.ainovel')
    fs.writeFileSync(archive, 'finished portable archive')
    digest = createHash('sha256').update(fs.readFileSync(archive)).digest('hex')
    store = reopen()
  })

  afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }))

  it('discovers existing personal, business and macOS sync folders without creating anything', async () => {
    expect(discoverOneDriveRoot({ OneDrive: path.join(fixture, 'gone'), OneDriveCommercial: sync }, fixture, 'win32')).toBe(sync)
    const cloud = path.join(fixture, 'Library', 'CloudStorage', 'OneDrive-Personal')
    fs.mkdirSync(cloud, { recursive: true })
    expect(discoverOneDriveRoot({}, fixture, 'darwin')).toBe(cloud)
    expect(discoverOneDriveRoot({}, path.join(fixture, 'other'), 'win32')).toBeNull()
    expect(await store.view()).toEqual({ root: sync, available: true, versions: [] })
    expect(listTemporaryDirectory(sync)).toEqual([])
  })

  it('remembers the chosen account, including when it goes offline, and rejects a stale selection', async () => {
    const work = path.join(fixture, 'Work')
    fs.mkdirSync(work)
    store.choose(work)
    expect((await reopen().view()).root).toBe(work)
    await expect(store.publish(sync, 'Book', archive, digest, verifySession)).rejects.toThrow('ONEDRIVE_FOLDER_UNAVAILABLE')
    fs.rmdirSync(work)
    expect(await reopen().view()).toEqual({ root: work, available: false, versions: [] })
    expect(fs.existsSync(work)).toBe(false)
  })

  it('publishes concurrent versions without overwriting and resolves only complete archives within the chosen folder', async () => {
    const save = () => store.publish(sync, '第一部/小说', archive, digest, verifySession)
    const [first, second] = await Promise.all([save(), save()])
    expect(first.title).toBe('第一部-小说')
    expect(first.id).not.toBe(second.id)
    const versions = (await store.view()).versions
    expect(versions.map(item => item.createdAt)).toEqual(versions.map(item => item.createdAt).sort().reverse())
    expect(versions).toHaveLength(2)
    for (const version of versions) {
      const file = await store.archive(sync, version.id)
      expect(fs.readFileSync(file)).toEqual(fs.readFileSync(archive))
      expect(listTemporaryDirectory(path.dirname(file)).map(entry => entry.name)).toEqual(['book.ainovel'])
    }
    await expect(store.archive(sync, first.id.replace(first.title, '../outside'))).rejects.toThrow('PORTABLE_RESTORE_ARCHIVE_MISSING')
    fs.unlinkSync(await store.archive(sync, first.id))
    expect((await store.view()).versions).toEqual([second])
  })

  it('does not publish partial copies after a digest mismatch or loss of the project session', async () => {
    await expect(store.publish(sync, 'Draft', archive, 'wrong', verifySession)).rejects.toThrow('ONEDRIVE_COPY_FAILED')
    await expect(store.publish(sync, 'Draft', archive, digest, () => { throw new Error('stale') })).rejects.toThrow('stale')
    expect(listTemporaryDirectory(oneDriveBackupDirectory(sync))).toEqual([])
  })

  it('rejects a redirected backup subdirectory', async () => {
    const outside = path.join(fixture, 'other')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(sync, 'Pagekin'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(store.publish(sync, 'Draft', archive, digest, verifySession)).rejects.toThrow('ONEDRIVE_FOLDER_UNAVAILABLE')
    expect(listTemporaryDirectory(outside)).toEqual([])
  })
})
