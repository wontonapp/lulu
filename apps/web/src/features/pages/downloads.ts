/** downloads.d.ts' extension allowlist; both the empty name and any other suffix are refused. */
const EXTENSIONS = new Set([
  'gif', 'png', 'jpg', 'jpeg', 'webp', 'mp4', 'webm', 'mov', 'txt', 'json', 'md', 'docx', 'pptx', 'epub', 'csv', 'ttf', 'html', 'svg', 'pdf', 'xlsx', 'zip', 'fig', 'ics', 'mp3', 'm4a', 'tif', 'tiff', 'otf', 'woff2', 'psd', 'ai', 'sketch',
])

const TYPES: Record<string, string> = {
  gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html', pdf: 'application/pdf', zip: 'application/zip',
}

export function downloadExtension(filename: string): string | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(filename)
  return match ? match[1]!.toLowerCase() : null
}

export function downloadType(filename: string): string {
  return TYPES[downloadExtension(filename) ?? ''] ?? 'application/octet-stream'
}

/** `rejected_extension` before anything reaches the viewer; the shell sanitizes the final name too. */
export function checkDownload(filename: unknown): { name: string; extension: string } {
  if (typeof filename !== 'string' || filename.trim() === '' || filename.length > 512) {
    throw { code: 'bad_request', message: '文件名不对' }
  }
  const name = filename.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 240)
  const extension = downloadExtension(name)
  if (!extension || !EXTENSIONS.has(extension)) throw { code: 'rejected_extension', message: `不能保存 .${extension ?? '?'} 文件` }
  return { name, extension }
}
