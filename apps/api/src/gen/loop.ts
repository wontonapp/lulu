import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const FFMPEG = 'ffmpeg'
const FFPROBE = 'ffprobe'

interface Probe {
  fps: number
  frames: number
}

async function probe(input: string): Promise<Probe> {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames,r_frame_rate', '-of', 'json', input], { timeout: 30_000 })
  const stream = (JSON.parse(stdout) as { streams?: { nb_read_frames?: string; r_frame_rate?: string }[] }).streams?.[0]
  const [num, den] = (stream?.r_frame_rate ?? '24/1').split('/').map(Number)
  const fps = den ? num! / den : 24
  const frames = Number(stream?.nb_read_frames ?? 0)
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(frames) || frames < 2) throw new Error(`probe failed: ${stdout.slice(0, 200)}`)
  return { fps, frames }
}

/**
 * Delivery copy of a loop facing clip. The model returns the first frame
 * again as its last frame, which makes a straight loop hitch. Drop that last
 * frame, the audio track, and encode H.264 yuv420p so every browser plays it.
 */
export async function makeLoop(input: string, output: string): Promise<void> {
  const { fps, frames } = await probe(input)
  await run(
    FFMPEG,
    ['-y', '-i', input, '-vf', `trim=end_frame=${frames - 1},setpts=PTS-STARTPTS`, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', output],
    { timeout: 120_000 },
  )
}

/**
 * Delivery copy of a clip that plays once: drop the audio track and re-encode
 * the picture so every browser plays it.
 */
export async function makeOnce(input: string, output: string): Promise<void> {
  const { fps } = await probe(input)
  await run(
    FFMPEG,
    ['-y', '-i', input, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', output],
    { timeout: 120_000 },
  )
}
