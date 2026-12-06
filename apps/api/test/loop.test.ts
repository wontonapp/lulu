import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vitest'

import { makeLoop, makeOnce } from '../src/gen/loop.js'

const run = promisify(execFile)
const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function withAudio(frames: number): Promise<{ dir: string; input: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'loop-test-'))
  dirs.push(dir)
  const input = path.join(dir, 'in.mp4')
  await run('ffmpeg', [
    '-y',
    '-f', 'lavfi', '-i', `testsrc=size=64x64:rate=10`,
    '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-frames:v', String(frames),
    '-t', String(frames / 10),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    input,
  ])
  return { dir, input }
}

describe('makeLoop', () => {
  it('drops the repeated last frame, the audio track, and encodes H.264 yuv420p', async () => {
    const { dir, input } = await withAudio(10)
    const output = path.join(dir, 'out.mp4')
    await makeLoop(input, output)
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=codec_name,pix_fmt,nb_read_frames,width,height', '-of', 'json', output])
    const body = JSON.parse(stdout) as { streams: { codec_name: string; pix_fmt: string; nb_read_frames: string; width: number; height: number }[]; [key: string]: unknown }
    expect(body.streams).toHaveLength(1)
    expect(body.streams[0]).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p', nb_read_frames: '9', width: 64, height: 64 })
    const audio = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'json', output])
    expect((JSON.parse(audio.stdout) as { streams: unknown[] }).streams).toHaveLength(0)
  })
})

describe('makeOnce', () => {
  it('drops the audio track and keeps the frame count and duration', async () => {
    const { dir, input } = await withAudio(10)
    const output = path.join(dir, 'out.mp4')
    const before = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', input])
    await makeOnce(input, output)
    const { stdout } = await run('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,nb_read_frames', '-show_entries', 'format=duration', '-of', 'json', output])
    const body = JSON.parse(stdout) as { streams: { codec_type: string; nb_read_frames: string }[]; format: { duration: string } }
    expect(body.streams.map((stream) => stream.codec_type)).toEqual(['video'])
    expect(body.streams[0]!.nb_read_frames).toBe('10')
    expect(Number(body.format.duration)).toBeCloseTo(Number(before.stdout), 1)
  })
})
