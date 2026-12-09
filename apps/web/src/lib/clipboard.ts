/**
 * The demo is served over plain HTTP on the LAN, where `navigator.clipboard`
 * does not exist (not a secure context). Fall back to a hidden textarea and
 * `execCommand('copy')`, which still works there.
 */
export async function copyText(text: string): Promise<void> {
  if (window.isSecureContext && navigator.clipboard) {
    await navigator.clipboard.writeText(text)
    return
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '0'
  area.style.left = '0'
  area.style.opacity = '0'
  area.style.pointerEvents = 'none'
  const host = document.activeElement?.closest('[role="dialog"]') ?? document.body
  host.appendChild(area)
  area.focus({ preventScroll: true })
  area.select()
  area.setSelectionRange(0, text.length)
  try {
    if (!document.execCommand('copy')) throw new Error('copy rejected')
  } finally {
    area.remove()
  }
}
