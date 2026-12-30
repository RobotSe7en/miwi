type Page = { offset?: number; limit?: number }
export function page(text: string, { offset = 0, limit = 8000 }: Page) {
  let end = Math.min(text.length, offset + limit)
  if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1)) && end < text.length)
    end += end === offset + 1 ? 1 : -1
  return {
    text: text.slice(offset, end),
    offset,
    length: text.length,
    nextOffset: end < text.length ? end : undefined,
  }
}
