/** Uploads files one at a time, reusing what a failed attempt already stored. */
export async function uploadMissing(
  files: File[],
  uploaded: Map<File, string>,
  uploadOne: (file: File) => Promise<string | undefined>,
  onProgress: (done: number, total: number, name: string) => void,
): Promise<string[]> {
  const out: string[] = []
  for (const [index, file] of files.entries()) {
    const already = uploaded.get(file)
    if (already) {
      out.push(already)
      continue
    }
    onProgress(index, files.length, file.name)
    const stored = await uploadOne(file)
    if (!stored) throw new Error(`上传没有返回路径：${file.name}`)
    uploaded.set(file, stored)
    out.push(stored)
  }
  return out
}
