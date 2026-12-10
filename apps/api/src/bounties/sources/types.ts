import type { Db } from '../../db.js'

export interface Source {
  kind: 'file' | 'page_version'
  ref: string
  name: string
  mime: string
  bytes: number
  group: 'task' | 'other_tasks' | 'pets' | 'pages'
  path: string
  taskId?: string
  taskTitle?: string
  createdAt: string
}

export interface ProviderCtx { db: Db; dataDir?: string; artifactsDir?: string }

export interface SourceProvider {
  kind: Source['kind']
  owns(ref: string): boolean
  list(ctx: ProviderCtx, userId: string, bountyId: string, workTaskId: string | null): Promise<Source[]>
  resolve(ctx: ProviderCtx, userId: string, bountyId: string, ref: string): Promise<Source | undefined>
  copy(source: Source, destination: string): Promise<number>
}
