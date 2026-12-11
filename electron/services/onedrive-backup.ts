import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OneDriveBackupVersion, OneDriveBackupView } from '../../src/shared/ipc-channels'
import { tryReadJsonFile, writeJsonFile } from '../utils/config-utils'

const BACKUP_FILE = 'book.ainovel'
const VERSION = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}\.\d{3}Z) - ([\s\S]+) - [a-z0-9]{6}$/iu
const unavailable = () => new Error('ONEDRIVE_FOLDER_UNAVAILABLE')
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

function existingDirectory(directory?: string): boolean {
  if (!directory || !path.isAbsolute(directory)) return false
  try { return fs.statSync(directory).isDirectory() } catch { return false }
}

export function discoverOneDriveRoot(env: Record<string, string | undefined> = process.env, home = os.homedir(), platform = process.platform): string | null {
  const candidates = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial]
  if (platform === 'darwin') {
    const cloudStorage = path.join(home, 'Library', 'CloudStorage')
    if (existingDirectory(cloudStorage)) {
      for (const name of fs.readdirSync(cloudStorage).sort()) {
        if (/^OneDrive(?:-|$)/iu.test(name)) candidates.push(path.join(cloudStorage, name))
      }
    }
  }
  candidates.push(path.join(home, 'OneDrive'))
  const directory = candidates.find(candidate => existingDirectory(candidate))
  return directory ? fs.realpathSync.native(directory) : null
}

const invalidCharacter = (character: string) => character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character)

function versionFromId(id: string): OneDriveBackupVersion | null {
  const match = VERSION.exec(id)
  if (!match || Array.from(id).some(invalidCharacter)) return null
  const createdAt = match[1] + ':' + match[2] + ':' + match[3]
  if (!Number.isFinite(Date.parse(createdAt))) return null
  return { id, title: match[4], createdAt }
}

export const oneDriveBackupDirectory = (root: string) => path.join(root, 'Pagekin', 'Backups')
export function isInsideDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
}

// Every child belongs to the selected sync root. A redirected child is never a backup destination.
async function physicalDirectory(directory: string): Promise<void> {
  const info = await fs.promises.lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || path.relative(directory, await fs.promises.realpath(directory)) !== '') {
    throw unavailable()
  }
}

async function backupDirectory(root: string, create: boolean): Promise<string> {
  await physicalDirectory(root)
  const directory = oneDriveBackupDirectory(root)
  for (const child of [path.dirname(directory), directory]) {
    if (create) {
      await fs.promises.mkdir(child).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      })
    }
    await physicalDirectory(child)
  }
  return directory
}

export class OneDriveBackups {
  constructor(private readonly preferencesFile: string, private readonly discover = discoverOneDriveRoot) {}

  root(): string | null {
    const saved = tryReadJsonFile<unknown>(this.preferencesFile)
    if (saved.status === 'missing') return this.discover()
    if (saved.status === 'ok' && typeof saved.value === 'string' && path.isAbsolute(saved.value)) return saved.value
    throw unavailable()
  }

  choose(directory: string): void {
    if (!existingDirectory(directory)) throw unavailable()
    writeJsonFile(this.preferencesFile, fs.realpathSync.native(directory))
  }

  assertRoot(expected: string): void {
    if (!expected || this.root() !== expected || !existingDirectory(expected)) throw unavailable()
  }

  async view(): Promise<OneDriveBackupView> {
    const root = this.root()
    if (!root || !existingDirectory(root)) return { root, available: false, versions: [] }
    let children: fs.Dirent[]
    try {
      children = await fs.promises.readdir(await backupDirectory(root, false), { withFileTypes: true })
    } catch (error) {
      if (missing(error)) return { root, available: true, versions: [] }
      throw unavailable()
    }
    const versions: OneDriveBackupVersion[] = []
    for (const child of children) {
      const version = child.isDirectory() && versionFromId(child.name)
      if (!version) continue
      const info = await fs.promises.lstat(path.join(oneDriveBackupDirectory(root), version.id, BACKUP_FILE))
        .catch(error => { if (!missing(error)) throw unavailable() })
      if (info?.isFile()) versions.push(version)
    }
    versions.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    return { root, available: true, versions }
  }

  async archive(root: string, id: string): Promise<string> {
    this.assertRoot(root)
    if (typeof id !== 'string' || !versionFromId(id)) throw new Error('PORTABLE_RESTORE_ARCHIVE_MISSING')
    try {
      const directory = path.join(await backupDirectory(root, false), id)
      await physicalDirectory(directory)
      const file = path.join(directory, BACKUP_FILE)
      if (!(await fs.promises.lstat(file)).isFile()) throw new Error('PORTABLE_ARCHIVE_SOURCE_UNSAFE')
      return file
    } catch (error) {
      if (missing(error)) throw new Error('PORTABLE_RESTORE_ARCHIVE_MISSING')
      throw error
    }
  }

  async publish(root: string, name: string, source: string, sha256: string, beforePublish: () => void): Promise<OneDriveBackupVersion> {
    this.assertRoot(root)
    const backups = await backupDirectory(root, true)
    const title = Array.from(name.trim(), character => invalidCharacter(character) ? '-' : character).slice(0, 48).join('') || 'Pagekin'
    const stamp = new Date().toISOString().replaceAll(':', '-')
    // A fresh directory reserves this version on any volume, including sync providers without hard links.
    const directory = await fs.promises.mkdtemp(path.join(backups, stamp + ' - ' + title + ' - '))
    const version = versionFromId(path.basename(directory))!
    const temporary = path.join(directory, 'book.tmp')
    try {
      await fs.promises.copyFile(source, temporary, fs.constants.COPYFILE_EXCL)
      const digest = createHash('sha256')
      for await (const chunk of fs.createReadStream(temporary)) digest.update(chunk)
      if (digest.digest('hex') !== sha256) throw new Error('ONEDRIVE_COPY_FAILED')
      this.assertRoot(root)
      await physicalDirectory(directory)
      beforePublish()
      await fs.promises.rename(temporary, path.join(directory, BACKUP_FILE))
      return version
    } catch (error) {
      await fs.promises.unlink(temporary).catch(() => {})
      await fs.promises.rmdir(directory).catch(() => {})
      throw error
    }
  }
}
