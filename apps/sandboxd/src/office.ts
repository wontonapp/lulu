import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'

/** LibreOffice input types we accept; anything else is refused up front. */
const EXT = /\.(docx?|xlsx?|pptx?|odt|ods|odp|pdf)$/i

export function convertible(name: string): boolean {
  return EXT.test(name)
}

export class OfficeError extends Error {
  readonly code: 'unopenable' | 'internal' | 'timeout'
  constructor(code: 'unopenable' | 'internal' | 'timeout', message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Reads exactly `source.pdf` from the container's output mount. O_NOFOLLOW
 * keeps a symlink planted in /out from making the host sandboxd read an
 * arbitrary path; fstat then requires one regular file with PDF magic.
 */
export async function readProduced(outputDir: string, name: string, maxBytes = 64 * 1024 * 1024): Promise<Buffer> {
  let handle
  try {
    handle = await open(path.join(outputDir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    throw new OfficeError('unopenable', 'converter produced no file')
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size === 0 || info.size > maxBytes) {
      throw new OfficeError('unopenable', info.size > maxBytes ? 'converted file is too large' : 'converted file is not a regular file')
    }
    const bytes = await handle.readFile()
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new OfficeError('unopenable', 'converted file is not a PDF')
    return bytes
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Same guards as readProduced, for the text converter output. */
export async function readProducedText(dir: string, name: string, maxBytes = 32 * 1024 * 1024): Promise<string> {
  let handle
  try {
    handle = await open(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    throw new OfficeError('unopenable', 'converter produced no file')
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size === 0 || info.size > maxBytes) throw new OfficeError('unopenable', 'converted file is not usable')
    return await handle.readFile({ encoding: 'utf8' })
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * Docker's non-TTY log stream is framed with an 8-byte header per write.
 * Strip it and the host temp paths before showing the tail to a user.
 */
export function cleanLogs(raw: Buffer, tempDir: string): string {
  const out: Buffer[] = []
  let at = 0
  while (at < raw.length) {
    const framed = raw.length - at >= 8 && raw[at]! <= 2 && raw[at + 1] === 0 && raw[at + 2] === 0 && raw[at + 3] === 0
    if (!framed) {
      out.push(raw.subarray(at))
      break
    }
    const size = raw.readUInt32BE(at + 4)
    at += 8
    out.push(raw.subarray(at, at + size))
    at += size
  }
  return Buffer.concat(out).toString('utf8').replaceAll(tempDir, '').trim()
}

/** Profile that keeps macros off and external links un-refreshed. */
export const PROFILE_XCU = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
 <item oor:path="/org.openoffice.Office.Common/LinkUpdate"><prop oor:name="UpdateLinksWhenLoading" oor:op="fuse"><value>1</value></prop></item>
</oor:items>
`
