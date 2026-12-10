export type VoiceErrorCode =
  | 'voice_disabled'
  | 'invalid_audio'
  | 'audio_too_large'
  | 'audio_too_long'
  | 'voice_rate_limited'
  | 'asr_not_open'
  | 'asr_busy'
  | 'asr_timeout'
  | 'asr_failed'
  | 'voice_decode_failed'
  | 'edit_too_short'
  | 'edit_heard_nothing'
  | 'edit_failed'
  | 'voice_live_busy'
  | 'voice_live_limited'

/** A refusal the route and the front end both understand. */
export class VoiceError extends Error {
  readonly statusCode: number
  readonly code: VoiceErrorCode

  constructor(statusCode: number, code: VoiceErrorCode, message: string) {
    super(message)
    this.name = 'VoiceError'
    this.statusCode = statusCode
    this.code = code
  }
}

export interface AsrResult {
  text: string
  /** Upstream's measured clip length; zero when it did not send one. */
  durationMs: number
}

export interface Transcriber {
  transcribe(bytes: Buffer, mediaType: 'audio/wav' | 'audio/ogg', signal: AbortSignal): Promise<AsrResult>
}
