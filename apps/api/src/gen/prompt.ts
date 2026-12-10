/**
 * The fixed half of every generation prompt. The mint agent only writes the
 * motion, so the look/constants stay reviewable here and cannot drift.
 */
export const BASE_PROMPT =
  'A soft plush toy ornament with realistic fluffy fur, exactly as in the first frame, with exactly the same colours and markings throughout. It is one round plush head, like a fluffy ball, exactly the same shape as in the first frame; the back of the head is a smooth round dome of fur. Its face is exactly as in the first frame: just two black felt block eyes, each with a stepped top edge, whenever they are open, and below the eyes only plain smooth soft fur. It faces the camera straight on the whole time. It sits alone on exactly the same plain background as in the first frame, with a soft contact shadow underneath; the background colour and the fur colour stay exactly the same. The camera is completely static and locked off. Soft studio lighting. Silent.'

/** User-designed characters keep whatever body, limbs, mouth and tail the design drew. */
export const USER_BASE_PROMPT =
  'A soft plush toy ornament with realistic fluffy fur, exactly as in the first frame, with exactly the same colours and markings throughout. It keeps exactly the same body shape, limbs, tail and face as in the first frame: the same two black felt block eyes, each with a stepped top edge, whenever they are open, and the same mouth if the character has one. It faces the camera straight on the whole time. It sits alone on exactly the same plain background as in the first frame, with a soft contact shadow underneath; the background colour and the fur colour stay exactly the same. The camera is completely static and locked off. Soft studio lighting. Silent.'

export const LOOP_TAIL = 'The motion continues evenly right up to the final frame, which matches the first frame exactly, so the clip loops seamlessly.'

export const ONCE_TAIL = 'The motion takes the whole clip, and the final frame matches the first frame exactly.'

export const MAX_MOTION_CHARS = 300

export type MotionTail = 'loop' | 'once'

/** Words that make the renderer grow a part or a face when written; whole words, any case. */
const BANNED_WORDS = /\b(no|not|never|without|camera|centred|centered|tail|mouth|nose|teeth|tongue|paw|leg|arm|body|confetti|particles|smile|grin|laugh|happy|pleased|delighted|surprised|startled|shocked|yawn|speak|talk|say|sing|eat|shout|think)\b/i

export function bannedWord(motion: string): string | undefined {
  return BANNED_WORDS.exec(motion)?.[0]
}

/** User characters may already have a body, mouth and tail; these words are safe. */
const USER_BANNED_WORDS = /\b(no|not|never|without|camera|centred|centered|smile|grin|laugh|happy|pleased|delighted|surprised|startled|shocked|yawn|speak|talk|say|sing|eat|shout|think|teeth|tongue|confetti|particles)\b/i

export function bannedUserWord(motion: string): string | undefined {
  return USER_BANNED_WORDS.exec(motion)?.[0]
}

export function stripTail(motion: string): string {
  let out = motion.trim()
  for (const tail of [LOOP_TAIL, ONCE_TAIL]) if (out.endsWith(tail)) out = out.slice(0, -tail.length)
  return out.trim()
}

export function finalPrompt(motion: string, tail: MotionTail, allowBody = false): string {
  const trimmed = motion.trim().replace(/\s+/g, ' ')
  return `${allowBody ? USER_BASE_PROMPT : BASE_PROMPT} ${trimmed} ${tail === 'loop' ? LOOP_TAIL : ONCE_TAIL}`
}
