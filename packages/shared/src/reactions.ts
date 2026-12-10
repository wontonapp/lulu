/**
 * A reaction is the pet's quick feeling about the exact message it answers:
 * one emoji on its own first line, peeled off the reply before it renders.
 *
 * The line has to hold exactly one emoji. `😀 今天不错` and `🔥🔥🔥` keep their
 * emoji as prose; only `😀\n今天不错` reacts.
 */

/** Longest emoji line (UTF-16 units) still treated as a reaction. */
const MAX_UNITS = 32

/** A line that can still become one emoji while it streams (keycap pieces included). */
const EMOJI_PREFIX = /^(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{E0020}-\u{E007F}\u200D\uFE0F\u20E3]|[ \t])*$/u
/** One digit can still grow into a keycap; 1024 is already an answer. */
const KEYCAP_PREFIX = /^[0-9#*]\uFE0F?$/u

const HAS_EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}]/u

/** Number keycaps read as step numbers too often to count as a reaction. */
const KEYCAP = /^[0-9#*]\uFE0F?\u20E3$/u
const ONE_REGIONAL = /^\p{Regional_Indicator}$/u
const ONE_MODIFIER = /^\p{Emoji_Modifier}$/u

/** Blank lines between the emoji and the body; the body keeps its indentation. */
const GAP = /^(?:[ \t]*\r?\n)+/

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** The line as a reaction emoji, or null when it is not exactly one. */
function emojiOf(line: string): string | null {
  const text = line.trim()
  if (text === '' || text.length > MAX_UNITS) return null
  if (!HAS_EMOJI.test(text)) return null
  if ([...graphemes.segment(text)].length !== 1) return null
  if (KEYCAP.test(text) || ONE_REGIONAL.test(text) || ONE_MODIFIER.test(text) || text.endsWith('\u200D')) return null
  return text
}

export interface ReactionSplit {
  /** The reaction emoji line when the text opens with one. */
  emoji?: string
  /** The text without the emoji line; the input when there is none. */
  body: string
  /** True while the text could still grow into an emoji line. */
  pending: boolean
}

/**
 * Split an opening reaction line off assistant text. `final` says the text is
 * complete; while streaming, a bare emoji is withheld until its line ends.
 */
export function splitReaction(text: string, final: boolean): ReactionSplit {
  const start = text.length - text.trimStart().length
  const head = text.slice(start)
  const newline = head.indexOf('\n')
  const line = (newline >= 0 ? head.slice(0, newline) : head).replace(/\r$/, '')
  const trimmed = line.trim()
  if (newline >= 0) {
    const emoji = emojiOf(line)
    if (!emoji) return { body: text, pending: false }
    return { emoji, body: head.slice(newline + 1).replace(GAP, ''), pending: false }
  }
  if (trimmed === '') return { body: text, pending: !final }
  const emoji = emojiOf(line)
  if (emoji) return final ? { emoji, body: '', pending: false } : { body: text, pending: true }
  return { body: text, pending: !final && trimmed.length <= MAX_UNITS && (EMOJI_PREFIX.test(trimmed) || KEYCAP_PREFIX.test(trimmed)) }
}

/** Who reacted with what; one lulu reacts at most once per message. */
export interface MessageReactionView {
  emoji: string
  agent: {
    userId: string
    /** `阿木的小白`, or `噜噜` for the default name. */
    name: string
    image: string | null
  }
}
