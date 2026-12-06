/**
 * The image half of the prompts is fixed code; the agent only fills the
 * appearance slots. Same rule as the motion prompts: the user's own sentence
 * never reaches the image model.
 */
export interface AppearanceSlots {
  animal: string
  colors: string[]
  accessories: string[]
  background?: string
}

const TAIL = 'Text, letters, border and watermark stay off the image.'

const KEEP = `the same soft realistic fluffy fur material and fibre detail, the same soft studio lighting, the same slight three-quarter camera angle, framing and size in frame, the same plain soft background with the same soft contact shadow, and exactly the same two black felt eyes - each eye a black felt block whose top edge is stepped, one side higher than the other, exactly as in the reference, placed the same way on the face. The face stays smooth fur below the eyes. Everything is one round plush fur ball: a single head, facing the camera straight on.`

const EDIT_KEEP = `the same fur material and fibre detail, the same two black felt eyes - each a black felt block whose top edge is stepped, one side higher than the other - the face stays smooth fur below the eyes, the same slight three-quarter angle, framing and size in frame, the same soft studio lighting, the same plain background and soft contact shadow. Everything is one round plush fur ball: a single head, facing the camera straight on.`

/** Appearance slots go verbatim into the image prompt; these words make the renderer grow parts or a face. */
const SLOT_BANNED = /\b(no|not|never|without|body|leg|legs|mouth|nose|paw|paws|arm|arms|smile|grin|laugh|happy|pleased|delighted|surprised|startled|shocked|yawn|speak|talk|say|sing|eat|shout|think)\b/i

const MAX_SLOT = 160
const SLOT_CHARS = /^[A-Za-z0-9 ,.'\-:;!/()]+$/

/** Trimmed English slot text; the message names the slot for the 400. */
export function slotText(value: unknown, name: string): string {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (text === '') throw new Error(`外观槽位 ${name} 空着`)
  if (text.length > MAX_SLOT) throw new Error(`外观槽位 ${name} 超过 ${MAX_SLOT} 字符`)
  if (!SLOT_CHARS.test(text)) throw new Error(`外观槽位 ${name} 只许英文、数字和常见标点`)
  return text
}

/** First forbidden word in an appearance slot, if any. */
export function bannedSlotWord(slots: AppearanceSlots): string | undefined {
  for (const text of [slots.animal, ...slots.colors, ...slots.accessories, slots.background ?? '']) {
    const hit = SLOT_BANNED.exec(text)?.[0]
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * New character from two references: the F0 cat for style and a close-up of
 * its face for the eyes and the plain plush face. A different creature in the
 * same style; the animal name alone pulls the face back to a real one. With a
 * photo of the owner's pet, its coat rides as a third reference.
 */
const PHOTO_LOOK = `Picture 3 is a photo of the real cat or dog this character copies. Take only its fur colours and markings from Picture 3 and wrap them around the whole round head, front, sides and back: the photo's body, legs, paws, tail, face, eyes and fur texture stay out, and a white chest is flat fur colour on the ball rather than a separate body. The eyes stay exactly the black felt blocks of Picture 2, the same size, the same place, each with the same stepped top edge.`

export function characterPrompt(slots: AppearanceSlots, tail = false, photo = false): string {
  const parts = [slotText(slots.animal, 'animal'), ...slots.colors.map((color, index) => slotText(color, `colors[${index}]`)), ...slots.accessories.map((item, index) => slotText(item, `accessories[${index}]`))]
  const background = slots.background === undefined || slots.background.trim() === '' ? 'the same plain soft background as in Picture 1' : slotText(slots.background, 'background')
  const keepBase = KEEP.replace('exactly as in the reference', 'exactly as in Picture 2')
  const keep = tail ? `${keepBase} The fur ball keeps one small tail at its side.` : keepBase
  const wear = slots.accessories.length > 0 ? ' Accessories sit on top of the head or at the side of the head.' : ''
  const look = photo ? ` ${PHOTO_LOOK}` : ''
  return `Picture 1 is the exact style reference. Picture 2 is a close-up of the reference face: two flat black felt blocks with stepped top edges on plain plush fur, with nothing else on the face.${look} Using Picture 1 as the style, create a different character in exactly the same style, with its face built exactly like Picture 2. Keep: ${keep} The new character is a soft plush stuffed toy head, one round fur ball: ${parts.join(', ')}. The animal side is only the ears, the tail, the colours and the accessories; everything else is plush, and the face is plain plush fur, smooth all the way down, where only the two flat felt eyes sit. Colour patches are printed flat on the fur and stay in the plane of the face.${wear} Background: ${background}. ${TAIL}`
}

/** Visible change on an existing pet; everything else must stay identical. */
export function appearancePrompt(slots: AppearanceSlots): string {
  const head = `Edit this image. Keep the character exactly as it is: ${EDIT_KEEP}`
  if (slots.accessories.length > 0) {
    const items = slots.accessories.map((item, index) => slotText(item, `accessories[${index}]`))
    return `${head} Add only one thing, worn on top of the head or at the side of the head: ${items.join(', ')}. Everything else stays exactly the same. ${TAIL}`
  }
  const parts = [slotText(slots.animal, 'animal'), ...slots.colors.map((color, index) => slotText(color, `colors[${index}]`))]
  return `${head} Change only this: ${parts.join(', ')}. Everything else stays exactly the same. ${TAIL}`
}
