const IMAGE_NAME = /\.(png|jpe?g|gif|webp|heic|heif)$/i

export function isImage(file: File): boolean {
  return file.type.startsWith('image/') || IMAGE_NAME.test(file.name)
}

/** Files on the clipboard, from `files` first and from `items` when a browser only fills those. */
export function clipboardFiles(data: DataTransfer, accept: (file: File) => boolean): File[] {
  const files = Array.from(data.files).filter(accept)
  if (files.length > 0) return files
  return Array.from(data.items ?? []).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null
    return file && accept(file) ? [file] : []
  })
}

/** Finder copies only the names of files; the browser cannot get at the files themselves. */
export function looksLikeFileNames(data: DataTransfer): boolean {
  if (data.types.includes('text/html') || data.types.includes('text/uri-list')) return false
  const lines = data.getData('text/plain').trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  return lines.length > 0 && lines.length <= 20 && lines.every((line) => {
    if (line.length > 255 || /[/\\:?#]/.test(line) || !IMAGE_NAME.test(line)) return false
    const stem = line.replace(IMAGE_NAME, '').trim()
    if (stem === '' || stem === '.') return false
    return !/\s/.test(line) || /^(?:截屏[\s\d]|Screenshot\s|Screen Shot\s|CleanShot\s|image\s|photo\s|IMG_\d)/i.test(line) || /\s\(\d+\)$/.test(stem)
  })
}
