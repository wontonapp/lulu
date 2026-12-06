import type { HealthProbe } from './types.js'

/**
 * Image generation is not attached yet. Both planned vendors sit behind this
 * one port, so the mint agent only ever sees `generate_image`:
 *
 * - OpenAI-compatible (`POST /v1/images/generations`, `/v1/images/edits`).
 * - MiniMax (model and call shape still to be supplied by the operator).
 *
 * The request shapes differ, but each adapter owns its own; callers pick a
 * backend by capability, never by vendor.
 */
export interface ImageCapabilities {
  maxWidth: number
  maxHeight: number
  /** Whether `edit` exists at all (GPT images do; a text-only model does not). */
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
  /** Echoed by backends that pick the seed when none was sent. */
  seed?: string
}

export interface ImageBackend {
  readonly id: string
  readonly label: string
  readonly maxConcurrent: number
  /** Physical card; video backends on the same device wait their turn. */
  readonly device: string
  readonly capabilities: ImageCapabilities
  /** Detailed probe behind `health`; carries the reason for the admin page. */
  probe(): Promise<HealthProbe>
  generate(prompt: string, options?: ImageOptions): Promise<ImageResult>
  edit(images: ImageResult[], prompt: string, options?: ImageOptions): Promise<ImageResult>
}
