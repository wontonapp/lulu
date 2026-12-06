import { open } from 'node:fs/promises'

import { convertOfficeText, withOffice } from './office-client.js'

const OFFICE = /\.(xlsx?|ods|docx?|pptx?|pdf)$/i

/** Files whose UTF-8 bytes are not readable text but whose words are worth reading. */
export function officeExt(file: string): boolean {
  return OFFICE.test(file)
}

const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04])
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const PDF = Buffer.from('%PDF', 'latin1')

async function head(file: string): Promise<Buffer> {
  const handle = await open(file, 'r')
  try {
    const bytes = Buffer.alloc(8)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    return bytes.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/**
 * Cheap first-bytes check before handing a file to LibreOffice. Encrypted
 * Office files are OLE containers, so either container signature passes;
 * random bytes renamed .docx fail immediately instead of a long guess.
 */
export async function sniffOffice(file: string): Promise<'ok' | 'bad' | 'unknown'> {
  if (!officeExt(file)) return 'unknown'
  const bytes = await head(file)
  if (bytes.length === 0) return 'bad'
  if (/\.pdf$/i.test(file)) return bytes.subarray(0, PDF.length).equals(PDF) ? 'ok' : 'bad'
  if (bytes.subarray(0, ZIP.length).equals(ZIP) || bytes.subarray(0, OLE.length).equals(OLE)) return 'ok'
  return 'bad'
}

/** Convert an Office/PDF file to plain text through sandboxd's isolated converter. */
export async function officeText(file: string, url: string, key: string): Promise<string> {
  return withOffice(() => convertOfficeText(url, key, file))
}
