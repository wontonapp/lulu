// Shared by the long-string layout checks (long-strings-no-sideways.mjs, long-strings-more.mjs):
// string builders, a geometry verifier and a temporary-admin helper. Everything is measured from
// layout and computed style, never from class names or interface copy.
import { DatabaseSync } from 'node:sqlite'

export const long = (head, n = 200) => head + 'a1b2c3d4e5'.repeat(Math.ceil(n / 10)).slice(0, n)

/** Runs `fn` with the user promoted to admin; the role and the SQLite handle are restored even when `fn` throws. */
export async function asAdmin(dbPath, userId, fn) {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA busy_timeout = 5000')
  try {
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(userId)
    return await fn()
  } finally {
    try {
      db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(userId)
    } finally {
      db.close()
    }
  }
}

/**
 * Collects problems into `problems`. `verify(width, label, locator, within, lines, options)`:
 * - the page does not scroll sideways; the text is not cut off sideways; it stays inside its frame (`within`, a selector of an ancestor, or ':parent');
 * - `lines`: at most that many lines high;
 * - `options.scroller`: the nearest clipping ancestor does not scroll sideways either (a page body that scrolls inside a box);
 * - `options.ellipsis`: the text is a single clipped line that really draws an ellipsis (a flex box never does);
 * - `options.wraps`: the text is shown whole, wrapped, not cut to one line with an ellipsis;
 * - `options.truncates`: the text is wider than its box, so the ellipsis check is not vacuous.
 * `keepsInside(width, label, locator, within)`: a control is fully visible inside the viewport and its frame, and nothing covers it.
 * `leftOf(width, label, textLocator, controlLocator)`: the last line of the text ends before the control starts.
 */
export function makeChecks(problems) {
  const verify = async (width, label, locator, within = null, lines = 0, options = {}) => {
    await locator.first().waitFor({ timeout: 20_000 })
    const seen = await locator.first().evaluate((node, args) => {
      const { within, scroller } = args
      const box = node.getBoundingClientRect()
      let clip = { left: 0, right: window.innerWidth }
      let clipper = null
      for (let up = node.parentElement; up; up = up.parentElement) {
        if (getComputedStyle(up).overflowX !== 'visible') {
          clip = up.getBoundingClientRect()
          clipper = up
          break
        }
      }
      const frame = (within === ':parent' ? node.parentElement : within && node.closest(within))?.getBoundingClientRect()
      if (frame) clip = { left: Math.max(clip.left, frame.left), right: Math.min(clip.right, frame.right) }
      const style = getComputedStyle(node)
      // A single block line that ends in an ellipsis is cut on purpose (a flex box never draws one); anything else must show all of its text.
      const clipped = style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap' && !style.display.includes('flex')
      const drawn = clipped && style.overflowX !== 'visible'
      return {
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cut: clipped ? 0 : node.scrollWidth - node.clientWidth,
        out: Math.max(box.right - clip.right, clip.left - box.left),
        height: node.clientHeight,
        line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
        drawn,
        clipped,
        truncated: node.scrollWidth > node.clientWidth + 1,
        side: scroller && clipper && clipper !== document.documentElement ? clipper.scrollWidth - clipper.clientWidth : 0,
      }
    }, { within, scroller: Boolean(options.scroller) })
    if (seen.page !== 0) problems.push(`${width} ${label}: 整页能横向滚（多出 ${seen.page}）`)
    if (seen.cut > 1) problems.push(`${width} ${label}: 文字被横着截掉（比框宽 ${seen.cut}）`)
    if (lines && seen.height > seen.line * lines + 2) problems.push(`${width} ${label}: 超过 ${lines} 行（高 ${seen.height}）`)
    if (seen.out > 1) problems.push(`${width} ${label}: 伸出了它的框（${Math.round(seen.out)}）`)
    if (seen.side > 1) problems.push(`${width} ${label}: 外层容器能横向滚（多出 ${seen.side}）`)
    if (options.ellipsis && !seen.drawn) problems.push(`${width} ${label}: 没有单行省略号`)
    if (options.wraps && seen.clipped) problems.push(`${width} ${label}: 被单行省略了，应该整段换行显示`)
    if (options.truncates && !seen.truncated) problems.push(`${width} ${label}: 长串没有比框宽，测试数据不够长`)
  }

  const keepsInside = async (width, label, locator, within = null) => {
    await locator.first().waitFor({ timeout: 20_000 })
    const seen = await locator.first().evaluate((node, within) => {
      const box = node.getBoundingClientRect()
      let clip = { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight }
      const frame = (within === ':parent' ? node.parentElement : within && node.closest(within))?.getBoundingClientRect()
      if (frame) clip = { left: Math.max(clip.left, frame.left), right: Math.min(clip.right, frame.right), top: Math.max(clip.top, frame.top), bottom: Math.min(clip.bottom, frame.bottom) }
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return {
        width: box.width,
        left: clip.left - box.left,
        right: box.right - clip.right,
        covered: !top || !(top === node || node.contains(top) || top.contains(node)),
      }
    }, within)
    if (seen.width <= 0) problems.push(`${width} ${label}: 控件没有宽度`)
    if (seen.left > 1 || seen.right > 1) problems.push(`${width} ${label}: 控件被挤出了可见范围（左 ${Math.round(seen.left)}，右 ${Math.round(seen.right)}）`)
    if (seen.covered) problems.push(`${width} ${label}: 控件被别的东西盖住了`)
  }

  const leftOf = async (width, label, text, control) => {
    await text.first().waitFor({ timeout: 20_000 })
    const textRight = await text.first().evaluate((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return Math.max(...[...range.getClientRects()].map((rect) => rect.right))
    })
    const controlLeft = await control.first().evaluate((node) => node.getBoundingClientRect().left)
    if (textRight > controlLeft + 1) problems.push(`${width} ${label}: 文字越过了右边的控件（${Math.round(textRight - controlLeft)}）`)
  }

  return { verify, keepsInside, leftOf }
}
