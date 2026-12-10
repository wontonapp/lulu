import { copyFile, mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'


import type { SourceProvider } from './types.js'
function mimeOf(name: string): string {
  const ext = path.extname(name).slice(1).toLowerCase()
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) return `image/${ext === 'jpg' ? 'jpeg' : ext}`
  if (['mp4', 'webm', 'mov'].includes(ext)) return `video/${ext === 'mov' ? 'quicktime' : ext}`
  return 'application/octet-stream'
}

export const pets: SourceProvider = {
  kind: 'file',
  owns(ref) { return ref.startsWith('pet:') },
  async list(ctx, userId) {
    if (!ctx.dataDir) throw new Error('宠物作品来源缺少 dataDir')
    const owned = ctx.db.raw.prepare("SELECT p.character_id, d.manifest FROM pets p JOIN item_definitions d ON d.id = p.character_id WHERE p.owner_id = ? AND p.status = 'active' AND p.character_id IS NOT NULL").all(userId) as unknown as { character_id: string; manifest: string }[]
    const out = []
    for (const pet of owned) {
      const title = (JSON.parse(pet.manifest) as { name?: string }).name ?? '宠物作品'
      const gen = ctx.db.raw.prepare('SELECT path, name, bytes, created_at FROM gen_files WHERE item_id = ?').all(pet.character_id) as unknown as { path: string; name: string; bytes: number; created_at: number }[]
      for (const file of gen) out.push({ kind: 'file' as const, ref: `pet:${pet.character_id}:${file.name}`, name: `${title} ${file.name}`, mime: mimeOf(file.name), bytes: file.bytes, group: 'pets' as const, path: file.path, createdAt: new Date(file.created_at).toISOString() })
      if (gen.length > 0) continue
      const dir = path.join(ctx.dataDir!, 'mint', 'media', 'items', pet.character_id)
      for (const name of (await readdir(dir).catch(() => [] as string[])).filter((one) => /\.(png|jpe?g|webp|gif|mp4|webm|mov)$/i.test(one))) {
        const info = await stat(path.join(dir, name)).catch(() => undefined); if (!info) continue
        out.push({ kind: 'file' as const, ref: `pet:${pet.character_id}:${name}`, name: `${title} ${name}`, mime: mimeOf(name), bytes: info.size, group: 'pets' as const, path: path.join(dir, name), createdAt: new Date(info.mtimeMs).toISOString() })
      }
    }
    return out
  },
  async resolve(ctx, userId, bountyId, ref) {
    return (await this.list(ctx, userId, bountyId, null)).find((one) => one.ref === ref)
  },
  async copy(source, destination) {
    await mkdir(path.dirname(destination), { recursive: true })
    await copyFile(source.path, destination)
    return source.bytes
  },
}
