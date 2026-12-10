/** Chat image generation is a port; the local implementation drives the GPU pool. */

/** Chat-image failures, using the shared ErrorCategory names. */
export type ImageGenFailure = 'upstream_unavailable' | 'upstream_timeout' | 'upstream_error'

export type ImageGenFailureCategory = ImageGenFailure
export const IMAGE_DAILY_LIMIT = 20
export const MAX_IMAGE_COUNT = 4
export const MAX_IMAGE_REFERENCES = 3
export const IMAGE_SIZES = ['1024x1024', '1024x768', '768x1024'] as const
export type ImageSize = (typeof IMAGE_SIZES)[number]

export interface ImageGenReference {
  name: string
  mime: string
  bytes: Buffer
}

export interface ImageGenRequest {
  prompt: string
  width: number
  height: number
  count: number
  references: ImageGenReference[]
}

export interface ImageGenHandle {
  id: string
  /** 1 is next; the running job holds 1 until it settles. */
  position: number
}



export interface ImageGenFile {
  name: string
  mime: string
  bytes: Buffer
}

export interface ImageGenStatus {
  state: 'queued' | 'running' | 'done' | 'failed'
  position: number | null
  /** Finished images of `count` so far. */
  done: number
  results: ImageGenFile[]
  error?: { category: ImageGenFailure; message: string }
}

/** Submit returns at once; status is polled until done or failed. */
export interface ImageGenProvider {
  submit(request: ImageGenRequest): Promise<ImageGenHandle>
  status(id: string): ImageGenStatus | undefined
  /** Drops a settled job and its bytes. */
  forget(id: string): void
  stop?(): void
}

export class ImageGenError extends Error {
  readonly category: ImageGenFailure | 'invalid_input' | 'quota_exceeded'

  constructor(category: ImageGenError['category'], message: string) {
    super(message)
    this.category = category
  }
}
