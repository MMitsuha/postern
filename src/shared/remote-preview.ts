export const previewChunkBytes = 64 * 1024

// Zero-based byte offsets. [start, end) contains only complete UTF-8 characters.
export type PreviewChunk = {
  start: number
  end: number
  size: number
  text: string
  incomplete?: boolean
}
