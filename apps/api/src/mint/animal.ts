/**
 * Cat and dog designs may repeat already minted ones; every other animal
 * still goes through the text and portrait similarity gates.
 */
export function catOrDog(request: Record<string, unknown>): boolean {
  const appearance = request.appearance as { animal?: unknown } | undefined
  const animal = appearance?.animal
  return typeof animal === 'string' && /\b(cat|kitten|dog|puppy)\b/i.test(animal)
}
