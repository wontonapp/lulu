// Types for the one upstream file in apps/web/vendor/capsule-club-ui; only what the gacha stage calls.
declare module 'capsule-club-ui/engine' {
  import type { Camera, Group, Mesh, Scene, ShaderMaterial, WebGLRenderer } from 'three'

  export interface Tier { cap: string; capShade: string; main: string; core: string; fx: string[]; smoke: string[] }
  export const TIERS: [null, Tier, Tier, Tier, Tier, Tier]
  export const INK: string
  export const holoTime: { value: number }

  export function toonMat(options?: {
    color?: string
    shade?: string
    deepShade?: string
    directShade?: boolean
    strokeScale?: number
  }): ShaderMaterial

  export class InkPipeline {
    constructor(renderer: WebGLRenderer, options?: { ss?: number; maxDimPx?: number })
    resize(cssWidth: number, cssHeight: number): void
    render(scene: Scene, camera: Camera): void
  }

  /** Returns a probe that is false while the tab is hidden or the element is off screen. */
  export function watchCanvasActive(element: Element, onResume?: () => void): () => boolean

  export function roundedBox(
    width: number,
    height: number,
    depth: number,
    radius: number,
    color: string,
    options?: { shade?: string; deepShade?: string; strokeScale?: number },
  ): Mesh<import('three').BufferGeometry, ShaderMaterial>

  export interface SplitCapsule {
    g: Group
    topPivot: Group
    botPivot: Group
    topMat: ShaderMaterial
    botMat: ShaderMaterial
    pidTop: number
    pidBot: number
  }
  export function makeSplitCapsule(radius?: number, strokeScale?: number): SplitCapsule
  export function styleSplitCapsule(capsule: SplitCapsule, tier: number, options?: { splitPids?: boolean }): void
  export function makeHoverShadow(width?: number, depth?: number, y?: number): Mesh

  interface ParticleSystem { ps: unknown[] }
  interface BurstOptions { origin?: [number, number, number]; speed?: number; colors?: string[]; up?: number; life?: number; g?: number; size?: number }
  interface FlashOptions { x?: number; y?: number; z?: number; color?: string; core?: string; holo?: boolean; maxScale?: number; dur?: number }
  export class FxStage {
    constructor(background: Scene, foreground: Scene)
    active: Set<unknown>
    systems: ParticleSystem[]
    smoke: ParticleSystem
    kira: ParticleSystem
    confetti: ParticleSystem
    burst(system: ParticleSystem, count: number, options?: BurstOptions): void
    spawnBurst(options?: FlashOptions): void
    spawnWave(options?: FlashOptions): void
    step(dt: number): void
  }
}
