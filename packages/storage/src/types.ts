/** A bind mount handed to the sandbox layer (A2). Paths are host-absolute. */
export interface MountSpec {
  hostPath: string
  mountPath: string
  mode: 'ro' | 'rw'
}

export type SharedMode = 'ro' | 'rw'

export interface SharedGrant {
  userId: string
  mode: SharedMode
}

export interface SharedSpace {
  name: string
  grants: SharedGrant[]
  createdAt: string
}

export interface StorageSettings {
  /** Host root every storage path must stay under. */
  root: string
  /** Per-user disk quota in bytes. */
  userQuotaBytes: number
  /** Versions kept per task before the oldest are pruned. */
  versionRetention: number
  trashRetentionDays: number
  fileMode: number
  dirMode: number
}

export interface VersionInfo {
  n: number
  createdAt: string
  reason: string
  reflink: boolean
  bytes: number
}

export type FileType = 'file' | 'dir' | 'symlink'

export interface DirEntry {
  name: string
  path: string
  type: FileType
  size: number
  mtime: string
}

export interface Deliverable {
  path: string
  name: string
  size: number
  mime: string
  createdAt: string
}

export interface Usage {
  userId: string
  bytes: number
  quotaBytes: number
  scannedAt: string
}
