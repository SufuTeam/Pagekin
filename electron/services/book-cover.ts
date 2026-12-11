import fs from 'node:fs'
import path from 'node:path'
import { isBookCover, MAX_BOOK_COVER_LENGTH } from '../../src/shared/book-cover'
import { CANONICAL_PROJECT_DIRECTORY } from '../../src/shared/project-format'
import { createSecureFileCapability, windowsSafeFileSystem } from '../security/windows-safe-file-system'

const coverFile = (root: string) => path.join(root, CANONICAL_PROJECT_DIRECTORY, 'book-cover.json')

export async function readBookCover(root: string): Promise<string | null> {
  if (!fs.existsSync(coverFile(root))) return null
  const file = createSecureFileCapability(root, coverFile(root))
  const value: unknown = JSON.parse(await windowsSafeFileSystem.readText(file, MAX_BOOK_COVER_LENGTH + 2))
  return isBookCover(value) ? value : null
}

export async function writeBookCover(root: string, cover: string | null, verifyBook: () => void): Promise<void> {
  if (cover !== null && !isBookCover(cover)) throw new Error('INVALID_BOOK_COVER')
  const file = createSecureFileCapability(root, coverFile(root))
  await windowsSafeFileSystem.writeTextAtomically(file, JSON.stringify(cover), verifyBook)
}
