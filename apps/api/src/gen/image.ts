import type { HealthProbe } from './types.js'

/** Callers pick a backend by capability, never by vendor. */
export interface ImageCapabilities {
  maxWidth: number
  maxHeight: number
  supportsEdit: boolean
}

export interface ImageOptions {
  width?: number
  height?: number
  seed?: string
}

export interface ImageResult {
  name: string
  mime: string
  bytes: Buffer
  seed?: string
}

export interface ImageBackend {
  readonly id: string
  readonly label: string
  readonly maxConcurrent: number
  /** Physical card; video backends on the same device wait their turn. */
  readonly device: string
  readonly capabilities: ImageCapabilities
  probe(): Promise<HealthProbe>
  generate(prompt: string, options?: ImageOptions): Promise<ImageResult>
  edit(images: ImageResult[], prompt: string, options?: ImageOptions): Promise<ImageResult>
}
