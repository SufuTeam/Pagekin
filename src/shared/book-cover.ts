export const BOOK_COVER_WIDTH = 480
export const BOOK_COVER_HEIGHT = 640
export const MAX_BOOK_COVER_LENGTH = 512 * 1024

export function isBookCover(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_BOOK_COVER_LENGTH
    && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/u.test(value)
}
