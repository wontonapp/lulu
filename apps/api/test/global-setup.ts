import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { Db, SCHEMA_VERSION } from '../src/db.js'

const run = promisify(execFile)
const CACHE_FORMAT = 1

/**
 * One private temp root per suite run. Other agents share TMPDIR and their
 * teardown cannot know which dirs appeared during our run, so a flat shared
 * directory loses files mid-test.
 *
 * Clips, derived images and default rosters are content-addressed. They live
 * in a cache next to TMPDIR so repeated runs reuse them; a format or schema
 * change wipes it.
 */
export default async function setup(): Promise<() => Promise<void>> {
  const cacheRoot = path.join(process.env.TMPDIR ?? os.tmpdir(), 'r32-suite-cache')
  await mkdir(cacheRoot, { recursive: true })
  const stamp = path.join(cacheRoot, 'stamp')
  const wanted = `${CACHE_FORMAT}-${SCHEMA_VERSION}`
  if ((await readFile(stamp, 'utf8').catch(() => '')) !== wanted) {
    await rm(path.join(cacheRoot, 'derived'), { recursive: true, force: true })
    await rm(path.join(cacheRoot, 'dbtemplates'), { recursive: true, force: true })
    await writeFile(stamp, wanted)
  }
  process.env.ZING_TEST_CACHE = cacheRoot
  process.env.MINT_MEDIA_CACHE = path.join(cacheRoot, 'derived')
  process.env.MINT_MEDIA_CACHE_MAX_BYTES = String(512 * 1024 * 1024)

  const root = await mkdtemp(path.join(os.tmpdir(), 'zrun-'))
  process.env.TMPDIR = root
  process.env.TMP = root
  process.env.TEMP = root
  const clips = path.join(root, 'clips')
  await mkdir(clips)
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=4', '-pix_fmt', 'yuv420p', '-an', path.join(clips, 'gray.mp4')])
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(clips, 'voiced.mp4')])
  process.env.ZING_TEST_CLIP_DIR = clips
  // One tool probe for the whole run; app instances reuse the versions.
  const probe = path.join(root, 'drawtext.mp4')
  const font = ['/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc'].find((file) => existsSync(file))
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=0.2', '-vf', `drawtext=${font ? `fontfile=${font}:` : ''}text=草稿`, '-frames:v', '1', probe])
  process.env.ZING_TEST_FFMPEG_VERSION = (await run('ffmpeg', ['-version'])).stdout.split('\n')[0] ?? ''
  process.env.ZING_TEST_FFPROBE_VERSION = (await run('ffprobe', ['-version'])).stdout.split('\n')[0] ?? ''
  process.env.ZING_TEST_MEDIA_OK = '1'
  const template = new Db(path.join(root, 'template.db'))
  template.close()
  process.env.ZING_TEST_DB_TEMPLATE = path.join(root, 'template.db')
  return async () => {
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
  }
}
