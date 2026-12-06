import { useState } from 'react'

/** The bits of a clip the tap logic needs; pet and agent clip types both fit. */
export interface TapClip {
  name: string
  url: string
  pending?: boolean
  failed?: boolean
  kind?: 'image' | 'video'
}

/**
 * One tap plays the pet's signature clip once. Shared by the chat header and
 * the pet page so both behave the same; the loop clip comes back when the tap
 * clip ends.
 */
export function usePetTap<T extends TapClip>(clips: T[]) {
  const signature = clips.find((clip) => clip.name.startsWith('signature') && clip.pending !== true && clip.failed !== true)
  const [clip, setClip] = useState<T | null>(null)
  const [token, setToken] = useState(0)
  const play = (one: T | undefined): void => {
    if (!one) return
    setClip(one)
    setToken((value) => value + 1)
  }
  return {
    clip,
    token,
    play,
    tap: () => play(signature),
    end: () => setClip(null),
  }
}
