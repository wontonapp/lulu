const BUILT_ASSET = /^assets\/.+\.(?:js|css)$/

/** Built js/css that index.html loads before the app runs: entry, modulepreloads, stylesheets. */
export function shellAssets(html: string): Set<string> {
  return new Set([...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((match) => match[1]!))
}

/**
 * Narrow the precache to the shell by what index.html references, not by chunk
 * names: the bundler renames shared chunks whenever imports move. Other files
 * (index.html, icons) pass through. The html is read only when a built asset
 * needs deciding; the dev service worker has none and no dist to read.
 */
export function precacheShell<T extends { url: string }>(entries: T[], readHtml: () => string): T[] {
  if (!entries.some((entry) => BUILT_ASSET.test(entry.url))) return entries
  const shell = shellAssets(readHtml())
  return entries.filter((entry) => !BUILT_ASSET.test(entry.url) || shell.has(entry.url))
}
