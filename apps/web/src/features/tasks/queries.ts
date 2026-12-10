import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { tasksKey } from '@/lib/query-keys'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useLive } from '@/features/events/live'
import { api } from '@/lib/api'
import { directFetch } from '@/lib/direct'
import { prepare } from '@/lib/upload-files'
import type { Project, ProjectDetail, ProjectFile, Task, TaskDetail } from '@/lib/types'
import { useCacheVerified } from '@/lib/query-cache'

export { tasksKey } from '@/lib/query-keys'

export const projectsKey = ['projects'] as const

function listOf(body: unknown): Task[] {
  if (Array.isArray(body)) return body as Task[]
  if (body && typeof body === 'object') {
    const value = body as { tasks?: unknown; items?: unknown }
    if (Array.isArray(value.tasks)) return value.tasks as Task[]
    if (Array.isArray(value.items)) return value.items as Task[]
  }
  return []
}

export function useTasks() {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    queryKey: tasksKey,
    enabled: verified,
    queryFn: async () => listOf(await api<unknown>('/api/tasks', { query: { limit: 200 } })),
    // Interrupted and waiting tasks only move when someone acts on them; the stream carries the rest.
    refetchInterval: live ? false : (query) => ((query.state.data ?? []).some((t) => t.status === 'queued' || t.status === 'running') ? 4000 : 60_000),
  })
}

/** Server-side search over titles, requests, conversation and delivered file names. */
export function useTaskSearch(query: string) {
  const q = query.trim()
  return useQuery({
    queryKey: ['task-search', q],
    queryFn: async () => listOf(await api<unknown>('/api/tasks', { query: { q, limit: 100 } })),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
  })
}

/**
 * Fire one warm-up when a task page opens. It is a single POST, not a poll;
 * failures are ignored because the page still works without a hot sandbox.
 */
export function useWarmTask(taskId: string | null, enabled = true): void {
  const verified = useCacheVerified()
  useEffect(() => {
    if (!taskId || !enabled || !verified) return
    void api(`/api/tasks/${encodeURIComponent(taskId)}/warm`, { method: 'POST', body: {} }).catch(() => undefined)
  }, [taskId, enabled, verified])
}

export interface UnreadAnchor {
  firstUnreadId: string | null
  firstUnreadSeq: number | null
  firstUnreadRoundId: string | null
  firstUnreadAt: string | null
  unread: number
}

const NO_ANCHOR: UnreadAnchor = { firstUnreadId: null, firstUnreadSeq: null, firstUnreadRoundId: null, firstUnreadAt: null, unread: 0 }

/**
 * The first unread item as it was when the visit started. The read cursor
 * moves while the reader scrolls, so the divider must not follow it.
 */
export function useUnreadAnchor(key: string, data: Pick<TaskDetail, 'firstUnreadId' | 'firstUnreadSeq' | 'firstUnreadRoundId' | 'firstUnreadAt' | 'unread'> | null | undefined, updatedAt = 0): UnreadAnchor {
  const [anchor, setAnchor] = useState<{ key: string; value: UnreadAnchor } | null>(null)
  const mountedAt = useRef(Date.now())
  const cleared = useRef(false)
  useEffect(() => {
    mountedAt.current = Date.now()
    setAnchor(null)
    cleared.current = false
  }, [key])
  useEffect(() => {
    if (!data) return
    // Restored cache can be a day old (unread 0 then); only a response fetched
    // after this visit may decide where the divider goes.
    if (updatedAt < mountedAt.current) return
    const value: UnreadAnchor = {
      firstUnreadId: data.firstUnreadId ?? null,
      firstUnreadSeq: data.firstUnreadSeq ?? null,
      firstUnreadRoundId: data.firstUnreadRoundId ?? null,
      firstUnreadAt: data.firstUnreadAt ?? null,
      unread: data.unread ?? 0,
    }
    if (anchor?.key !== key) {
      setAnchor({ key, value })
      cleared.current = (data.unread ?? 0) === 0
      return
    }
    // Partial reads keep the entry divider; a later unread replaces it only
    // after this whole batch was cleared.
    if ((data.unread ?? 0) === 0) {
      cleared.current = true
      return
    }
    if (!cleared.current) return
    if (value.firstUnreadId !== null && value.firstUnreadId !== anchor.value.firstUnreadId) {
      setAnchor({ key, value })
      cleared.current = false
    }
  }, [data, key, updatedAt, anchor])
  return anchor?.key === key ? anchor.value : NO_ANCHOR
}

export function useConfirmRead(taskId: string | null, extraKeys: readonly (readonly unknown[])[] = [], enabled = true) {
  const verified = useCacheVerified()
  const client = useQueryClient()
  const last = useRef(0)
  useEffect(() => {
    last.current = 0
  }, [taskId])
  return useCallback(
    (seq: number) => {
      if (!enabled || !verified || !taskId || seq <= last.current) return
      last.current = seq
      void api(`/api/tasks/${encodeURIComponent(taskId)}/read`, { method: 'POST', body: { seq } })
        .then(() => {
          // Only a read through the newest seq may clear locally; a partial
          // read already reached the server, so its remaining count is fetched.
          const cached = client.getQueryData<TaskDetail>(['task', taskId])
          const latest = Math.max(0, ...(cached?.messages ?? []).map((row) => row.seq))
          const all = latest > 0 && seq >= latest
          if (all) {
            client.setQueryData<Task[]>(tasksKey, (old) => old?.map((task) => (task.id === taskId ? { ...task, unread: false } : task)))
            // Keep the local cursor coherent for views that read it, then let
            // the server settle a cache that may have been a message behind.
            client.setQueryData<{ unread?: number; readSeq?: number }>(['task', taskId], (old) => (old ? { ...old, unread: 0, readSeq: Math.max(old.readSeq ?? 0, seq) } : old))
          }
          void client.invalidateQueries({ queryKey: ['task', taskId] })
          client.setQueryData<{ agent?: { mainChatId?: string; unread?: boolean }; tasks?: unknown[] }>(['agent-overview'], (old) =>
            old
              ? {
                  ...old,
                  agent: all && old.agent?.mainChatId === taskId ? { ...old.agent, unread: false } : old.agent,
                  tasks: old.tasks?.map((row) => (all && Array.isArray(row) && row[0] === taskId ? [...row.slice(0, 5), false, ...row.slice(6)] : row)),
                }
              : old,
          )
          // The badge total comes from the server; refresh it after any read.
          void client.invalidateQueries({ queryKey: ['agent-overview'] })
          for (const key of extraKeys) void client.invalidateQueries({ queryKey: key })
        })
        .catch(() => undefined)
    },
    [client, enabled, extraKeys, taskId, verified],
  )
}

/** The view is read-only now; it may be fetched as often as the page likes. */
export function useTaskDetail(taskId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['task', taskId],
    queryFn: () => api<TaskDetail>(`/api/tasks/${encodeURIComponent(taskId ?? '')}`),
    enabled: !!taskId && enabled,
  })
}

export function useCreateTask() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { prompt: string; attachments?: string[]; projectId?: string }) =>
      api<{ task: Task; queuePosition?: number }>('/api/tasks', { method: 'POST', body: input }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: tasksKey })
      void client.invalidateQueries({ queryKey: projectsKey })
    },
  })
}

export function useTaskAction() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ taskId, action, body }: { taskId: string; action: 'stop' | 'continue' | 'messages'; body?: unknown }) =>
      api<unknown>(`/api/tasks/${encodeURIComponent(taskId)}/${action}`, { method: 'POST', body: body ?? {} }),
    onSettled: () => void client.invalidateQueries({ queryKey: tasksKey }),
  })
}

export function useDeleteTask() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (taskId: string) => api<unknown>(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: tasksKey }),
  })
}

export function useUpdateTask() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ taskId, ...change }: { taskId: string; title?: string; pinned?: boolean; archived?: boolean }) =>
      api<unknown>(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: change }),
    onMutate: async ({ taskId, ...change }) => {
      await client.cancelQueries({ queryKey: tasksKey })
      const before = client.getQueryData<Task[]>(tasksKey)
      client.setQueryData<Task[]>(tasksKey, (rows) => rows?.map((row) => (row.id === taskId ? { ...row, ...change } : row)))
      return { before }
    },
    onError: (_error, _change, context) => {
      if (context?.before) client.setQueryData(tasksKey, context.before)
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: tasksKey })
      void client.invalidateQueries({ queryKey: ['task'] })
    },
  })
}

/** Uploads into the task's `uploads/` (A3). Returns workspace-relative paths. */
export async function uploadToTask(taskId: string, files: File[]): Promise<string[]> {
  const form = new FormData()
  for (const file of files) {
    const prepared = await prepare(file)
    form.append('file', prepared.blob, prepared.name)
  }
  const response = await directFetch(`/api/tasks/${encodeURIComponent(taskId)}/files/upload?path=uploads`, taskId, {
    method: 'POST',
    body: form,
  })
  if (!response.ok) throw new Error(`文件上传失败（${response.status}）`)
  const body = (await response.json()) as { files?: { path: string }[] }
  return (body.files ?? []).map((f) => f.path)
}

/** Staging upload before a task exists (needs A1's `/api/uploads`). */
export async function uploadStaging(files: File[]): Promise<string[]> {
  const form = new FormData()
  for (const file of files) form.append('file', file, file.name)
  const response = await directFetch('/api/uploads', '', { method: 'POST', body: form })
  if (!response.ok) throw new Error(`文件上传失败（${response.status}）`)
  const body = (await response.json()) as { files?: { path: string }[] }
  return (body.files ?? []).map((f) => f.path)
}

export function useProjects() {
  const verified = useCacheVerified()
  return useQuery({
    queryKey: projectsKey,
    enabled: verified,
    queryFn: async () => {
      const body = await api<{ projects?: Project[] }>('/api/projects')
      return body.projects ?? []
    },
  })
}

export function useProject(projectId: string | null) {
  return useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api<ProjectDetail>(`/api/projects/${encodeURIComponent(projectId ?? '')}`),
    enabled: !!projectId,
  })
}

export function useProjectTasks(projectId: string | null) {
  const live = useLive()
  return useQuery({
    queryKey: ['project-tasks', projectId],
    queryFn: async () => {
      const body = await api<{ tasks?: Task[] }>(`/api/projects/${encodeURIComponent(projectId ?? '')}/tasks`)
      return body.tasks ?? []
    },
    enabled: !!projectId,
    refetchInterval: live ? false : (query) => ((query.state.data ?? []).some((task) => task.status === 'running' || task.status === 'queued') ? 4000 : 60_000),
  })
}

export function useCreateProject() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string; description?: string; color?: string; icon?: string }) =>
      api<{ project: Project }>('/api/projects', { method: 'POST', body: input }),
    onSuccess: () => void client.invalidateQueries({ queryKey: projectsKey }),
  })
}

export function useUpdateProject(projectId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { name?: string; description?: string; requirements?: string; color?: string; icon?: string }) =>
      api<{ project: Project }>(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body: input }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['project', projectId] })
      void client.invalidateQueries({ queryKey: projectsKey })
    },
  })
}

export function useDeleteProject() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (projectId: string) => api<unknown>(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: projectsKey }),
  })
}

export function useProjectMembers(projectId: string) {
  const client = useQueryClient()
  const add = useMutation({
    mutationFn: (input: { username: string; access: 'edit' | 'read' }) =>
      api<unknown>(`/api/projects/${encodeURIComponent(projectId)}/members`, { method: 'POST', body: input }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['project', projectId] }),
  })
  const change = useMutation({
    mutationFn: (input: { userId: string; access: 'edit' | 'read' }) =>
      api<unknown>(`/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(input.userId)}`, { method: 'PATCH', body: { access: input.access } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['project', projectId] }),
  })
  const remove = useMutation({
    mutationFn: (userId: string) =>
      api<unknown>(`/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['project', projectId] }),
  })
  return { add, change, remove }
}

export function useProjectFiles(projectId: string) {
  const client = useQueryClient()
  const key = ['project-files', projectId]
  const list = useQuery({
    queryKey: key,
    queryFn: async () => {
      const body = await api<{ entries?: ProjectFile[] }>(`/api/projects/${encodeURIComponent(projectId)}/files`)
      return (body.entries ?? []).filter((entry) => entry.type === 'file' || entry.type === 'dir')
    },
  })
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      const form = new FormData()
      for (const file of files) form.append('file', file, file.name)
      return api<unknown>(`/api/projects/${encodeURIComponent(projectId)}/files/upload`, { method: 'POST', form })
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: key }),
  })
  const remove = useMutation({
    mutationFn: (path: string) =>
      api<unknown>(`/api/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: key }),
  })
  const rename = useMutation({
    mutationFn: (input: { from: string; to: string }) =>
      api<unknown>(`/api/projects/${encodeURIComponent(projectId)}/files/rename`, { method: 'POST', body: input }),
    onSuccess: () => void client.invalidateQueries({ queryKey: key }),
  })
  return { list, upload, remove, rename }
}
