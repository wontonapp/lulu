import { useState } from 'react'

import { Cat, Flask } from '@/components/icons'
import { useReducedMotion } from '@/lib/motion'
import { cn } from '@/lib/utils'

import type { Kind } from './types'

const ENTRY = {
  character: { label: '新角色', file: 'mint-entry-character', Icon: Cat },
  transform: { label: '药水', file: 'mint-entry-transform', Icon: Flask },
} as const

/**
 * One of the two "what to design" tiles. Its cover and clip are files the
 * server may not have; a tile whose cover did not come says so instead of
 * standing black, and picks the kind all the same.
 */
export function MintEntry({ kind, picked, onPick }: { kind: Extract<Kind, 'character' | 'transform'>; picked: boolean; onPick: () => void }) {
  const { label, file, Icon } = ENTRY[kind]
  const [cover, setCover] = useState<'waiting' | 'shown' | 'missing'>('waiting')
  const [clip, setClip] = useState<'idle' | 'playing' | 'missing'>('idle')
  // With motion off no <video> exists at all: unmounting stops a clip that was
  // already playing, and the cover (or its icon fallback) is what stays.
  const still = useReducedMotion()
  const playing = !still && clip === 'playing'
  return (
    <button
      type="button"
      onClick={onPick}
      data-kubai-trigger
      className={cn('pet-frame relative aspect-square overflow-hidden rounded-xl border bg-muted text-left', picked ? 'border-primary ring-2 ring-primary/15' : 'hover:border-foreground/30')}
    >
      {cover !== 'missing' && (
        <img
          src={`/api/mint/ui/${file}-poster.png`}
          alt=""
          className="absolute inset-0 size-full object-cover"
          onLoad={() => setCover('shown')}
          onError={() => setCover('missing')}
        />
      )}
      {!still && clip !== 'missing' && (
        <video
          className={cn('absolute inset-0 size-full object-cover', clip !== 'playing' && 'opacity-0')}
          src={`/api/mint/ui/${file}.mp4`}
          muted
          playsInline
          autoPlay
          loop
          onPlaying={() => setClip('playing')}
          onError={() => setClip('missing')}
        />
      )}
      {cover === 'missing' && !playing ? (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center">
          <Icon className="size-10" />
          <span className="text-sm font-medium">{label}</span>
          <span className="text-xs text-muted-foreground">封面没加载出来，照常可以点。</span>
        </span>
      ) : (
        <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-3 pt-8 pb-2 text-sm font-medium text-white">{label}</span>
      )}
    </button>
  )
}
