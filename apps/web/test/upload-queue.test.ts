import { describe, expect, it } from 'vitest'
import { classify } from '../src/lib/upload-files'
import { listUploads, putUpload, type UploadItem } from '../src/lib/upload-queue'

const row = (id: string, userId: string): UploadItem => ({
  id,
  userId,
  clientId: `c-${id}`,
  taskId: 'task',
  name: 'a.jpg',
  sourceName: 'a.jpg',
  size: 3,
  mime: 'image/jpeg',
  sha256: 'x',
  transform: 'none',
  state: 'done',
  offset: 3,
  attempts: 1,
  blob: new Blob(['abc']),
})

describe('upload queue', () => {
  it('keeps unfinished files apart per account', async () => {
    await putUpload(row('one', 'alice'))
    await putUpload(row('two', 'bob'))
    expect((await listUploads('alice')).map((one) => one.id)).toEqual(['one'])
    expect((await listUploads('bob')).map((one) => one.id)).toEqual(['two'])
  })
})

describe('upload failure copy', () => {
  it('names the cause instead of echoing the transport', () => {
    expect(classify(new TypeError('Failed to fetch'))).toContain('网络')
    expect(classify(new Error('上传失败（413）'))).toContain('512 MB')
    expect(classify(new Error('上传失败（415）'))).toContain('格式')
    expect(classify(new Error('服务器出错（503）'))).toContain('服务器')
  })
})
