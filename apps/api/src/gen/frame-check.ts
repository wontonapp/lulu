import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const FFMPEG = 'ffmpeg'
/** Both sides are compared this small; structure survives, fur noise does not. */
const SIDE = 64
/** Pixels this close to the portrait's corner colour count as background. */
const BACKGROUND_RADIUS = 40
const FRAME_TIMEOUT_MS = 20_000

/**
 * Worst allowed deviation from the character's portrait, per sampled frame.
 * Calibrated on every shipped default clip plus the V1 samples (good) and the
 * five known-bad cuts (see the A50b task): background share 0.055 vs 0.098,
 * colour 33.7 vs 45.4, grey/edge correlation 0.149 vs 0.112. Midpoints leave room
 * for fur noise without letting a zoom, a turned head or a colour flip pass.
 */
const MAX_BACKGROUND_DELTA = 0.075
const MAX_COLOR_DELTA = 38
const MIN_GREY_CORRELATION = 0.13

export interface FrameScores {
  /** Absolute difference in background share against the portrait. */
  background: number
  /** Mean absolute RGB difference, 0–255. */
  color: number
  /** Correlation of the grey pictures, −1–1. */
  grey: number
}

export interface FrameVerdict {
  ok: boolean
  /** The worst frame; the first one that breaks all three is not special. */
  worst: FrameScores
  frames: number
  /** Seconds of the first frame that broke a threshold. */
  frameAt?: number
}

function greyOf(raw: Buffer): Float64Array {
  const grey = new Float64Array(SIDE * SIDE)
  for (let index = 0; index < grey.length; index += 1) {
    const offset = index * 3
    grey[index] = (raw[offset]! * 0.299 + raw[offset + 1]! * 0.587 + raw[offset + 2]! * 0.114) / 255
  }
  return grey
}

function sobel(grey: Float64Array): Float64Array {
  const edge = new Float64Array(grey.length)
  for (let y = 1; y < SIDE - 1; y += 1) {
    for (let x = 1; x < SIDE - 1; x += 1) {
      const at = (dy: number, dx: number): number => grey[(y + dy) * SIDE + (x + dx)]!
      const gx = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1)
      const gy = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1)
      edge[y * SIDE + x] = Math.hypot(gx, gy)
    }
  }
  return edge
}

function correlation(left: Float64Array, right: Float64Array): number {
  let leftMean = 0
  let rightMean = 0
  for (let index = 0; index < left.length; index += 1) {
    leftMean += left[index]!
    rightMean += right[index]!
  }
  leftMean /= left.length
  rightMean /= right.length
  let cross = 0
  let leftEnergy = 0
  let rightEnergy = 0
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]! - leftMean
    const b = right[index]! - rightMean
    cross += a * b
    leftEnergy += a * a
    rightEnergy += b * b
  }
  const energy = Math.sqrt(leftEnergy * rightEnergy)
  return energy === 0 ? 0 : cross / energy
}

interface Picture {
  raw: Buffer
  grey: Float64Array
  edge: Float64Array
}

async function picture(file: string, at?: number): Promise<Picture> {
  const args = at === undefined
    ? ['-y', '-i', file]
    : ['-y', '-ss', at.toFixed(2), '-i', file]
  const base = [...args, '-frames:v', '1', '-vf', `scale=${SIDE}:${SIDE}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']
  let raw: Buffer
  try {
    const { stdout } = await run(FFMPEG, base, { timeout: FRAME_TIMEOUT_MS, encoding: 'buffer', maxBuffer: SIDE * SIDE * 4 })
    raw = stdout
  } catch {
    // Seeking past the last frame exits non-zero on some builds.
    if (at === undefined) throw new Error(`${file}: 取不到画面`)
    const { stdout } = await run(FFMPEG, [...args.slice(2), '-frames:v', '1', '-vf', `scale=${SIDE}:${SIDE}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], {
      timeout: FRAME_TIMEOUT_MS,
      encoding: 'buffer',
      maxBuffer: SIDE * SIDE * 4,
    })
    raw = stdout
  }
  if (raw.length < SIDE * SIDE * 3) {
    const { stdout } = await run(FFMPEG, ['-y', '-i', file, '-frames:v', '1', '-vf', `scale=${SIDE}:${SIDE}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], {
      timeout: FRAME_TIMEOUT_MS,
      encoding: 'buffer',
      maxBuffer: SIDE * SIDE * 4,
    })
    raw = stdout
  }
  if (raw.length < SIDE * SIDE * 3) throw new Error(`${file}: 画面是空的`)
  const grey = greyOf(raw)
  return { raw, grey, edge: sobel(grey) }
}

/** Share of pixels near a colour; the portrait's corner gives the backdrop. */
function backgroundShare(raw: Buffer, color: [number, number, number]): number {
  let hits = 0
  for (let offset = 0; offset < raw.length; offset += 3) {
    if (Math.hypot(raw[offset]! - color[0], raw[offset + 1]! - color[1], raw[offset + 2]! - color[2]) <= BACKGROUND_RADIUS) hits += 1
  }
  return hits / (SIDE * SIDE)
}

function compare(reference: Picture, color: [number, number, number], background: number, frame: Picture): FrameScores {
  let delta = 0
  for (let offset = 0; offset < frame.raw.length; offset += 3) {
    delta += Math.abs(frame.raw[offset]! - reference.raw[offset]!)
    delta += Math.abs(frame.raw[offset + 1]! - reference.raw[offset + 1]!)
    delta += Math.abs(frame.raw[offset + 2]! - reference.raw[offset + 2]!)
  }
  return {
    background: Math.abs(background - backgroundShare(frame.raw, color)),
    color: delta / (SIDE * SIDE * 3),
    // Grey and edges both must hold; a zoom keeps colours but loses the edges.
    grey: Math.min(correlation(reference.grey, frame.grey), correlation(reference.edge, frame.edge)),
  }
}

function backdrop(reference: Picture): [number, number, number] {
  let red = 0
  let green = 0
  let blue = 0
  let count = 0
  for (let y = 0; y < 4; y += 1) {
    for (const x of [0, 1, 2, 3, SIDE - 4, SIDE - 3, SIDE - 2, SIDE - 1]) {
      const offset = (y * SIDE + x) * 3
      red += reference.raw[offset]!
      green += reference.raw[offset + 1]!
      blue += reference.raw[offset + 2]!
      count += 1
    }
  }
  return [red / count, green / count, blue / count]
}

/** Seconds of the clip; a broken probe counts as one frame. */
async function seconds(file: string): Promise<number> {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { timeout: FRAME_TIMEOUT_MS })
    const value = Number(stdout.trim())
    return Number.isFinite(value) && value > 0 ? value : 0.5
  } catch {
    return 0.5
  }
}

/**
 * Compares the first frame, the last frame and one frame every half second
 * against the character portrait. The clip fails when any frame leaves the
 * threshold; callers regenerate once with another seed, then give up.
 */
export async function checkFrames(video: string, portrait: string): Promise<FrameVerdict> {
  const reference = await picture(portrait)
  const color = backdrop(reference)
  const background = backgroundShare(reference.raw, color)
  const duration = await seconds(video)
  const times: number[] = [0]
  for (let at = 0.5; at < duration - 0.1; at += 0.5) times.push(at)
  times.push(Math.max(0, duration - 0.05))
  const pictures: Picture[] = []
  for (const at of times) pictures.push(await picture(video, at))
  let worst: FrameScores = { background: 0, color: 0, grey: 1 }
  let ok = true
  let frameAt: number | undefined
  for (const [index, frame] of pictures.entries()) {
    const scores = compare(reference, color, background, frame)
    worst = {
      background: Math.max(worst.background, scores.background),
      color: Math.max(worst.color, scores.color),
      grey: Math.min(worst.grey, scores.grey),
    }
    if (scores.background > MAX_BACKGROUND_DELTA || scores.color > MAX_COLOR_DELTA || scores.grey < MIN_GREY_CORRELATION) {
      ok = false
      frameAt ??= times[index]
    }
  }
  return { ok, worst, frames: pictures.length, ...(frameAt === undefined ? {} : { frameAt }) }
}
