/**
 * Which turns may read the owner's private memory. Visitors and other people's
 * turns on a private task do not; project, co-build and group/DM stay out
 * because several people can replay them.
 */
export function readsMemory(input: {
  kind: string
  projectId: string | null
  claimId: string | null
  role: string | null
  visitor: boolean
  ownerTurn: boolean
  memoryEnabled: boolean
}): boolean {
  if (!input.memoryEnabled || input.visitor || !input.ownerTurn) return false
  if (input.kind === 'cobuild') return false
  if (input.projectId !== null || input.claimId !== null || input.role !== null) return false
  return input.kind === 'main' || input.kind === 'side' || input.kind === 'task'
}
