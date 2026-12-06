import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { useLive } from '@/features/events/live'
import { api } from '@/lib/api'
import { directFetch } from '@/lib/direct'
import type { Project, ProjectDetail, ProjectFile, Task, TaskDetail } from '@/lib/types'

export const tasksKey = ['tasks'] as const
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
  return useQuery({
    queryKey: tasksKey,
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
export function useWarmTask(taskId: string | null): void {
  useEffect(() => {
    if (!taskId) return
    void api(`/api/tasks/${encodeURIComponent(taskId)}/warm`, { method: 'POST', body: {} }).catch(() => undefined)
  }, [taskId])
}

export interface UnreadBoundary {
  readAt: number
  unread: number
  firstUnreadRoundId?: string | null
  firstUnreadAt?: string | null
  firstUnreadId?: string | null
}

/**
 * The stored read mark, fetched without marking (a peek), before the page's
 * own view call advances it. The first answer wins so a refetch cannot turn an
 * open boundary into 0.
 */
export function useUnreadBoundary<T extends UnreadBoundary>(key: string, load: () => Promise<T>, enabled = true): T | null {
  const [data, setData] = useState<T | null>(null)
  const settled = useRef<string | null>(null)
  const latest = useRef(load)
  latest.current = load
  useEffect(() => {
    if (!enabled) return
    let live = true
    void latest.current().then(
      (body) => {
        if (!live || settled.current === key) return
        settled.current = key
        setData(body)
      },
      () => {
        // Without a mark the page still opens; it just has no split to show.
        if (!live || settled.current === key) return
        settled.current = key
        setData({ readAt: Date.now(), unread: 0 } as T)
      },
    )
    return () => {
      live = false
    }
  }, [key, enabled])
  return data
}

/** `since` pins the unread boundary; the request waits for `enabled`. */
export function useTaskDetail(taskId: string | null, since: number | null = null, enabled = true) {
  return useQuery({
    queryKey: ['task', taskId],
    queryFn: () => api<TaskDetail>(`/api/tasks/${encodeURIComponent(taskId ?? '')}`, { query: since === null ? {} : { since: String(since) } }),
    enabled: !!taskId && enabled,
    retry: false,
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
  for (const file of files) form.append('file', file, file.name)
  const response = await directFetch(`/api/tasks/${encodeURIComponent(taskId)}/files/upload?path=uploads`, taskId, {
    method: 'POST',
    body: form,
  })
  if (!response.ok) throw new Error(`upload ${response.status}`)
  const body = (await response.json()) as { files?: { path: string }[] }
  return (body.files ?? []).map((f) => f.path)
}

/** Staging upload before a task exists (needs A1's `/api/uploads`). */
export async function uploadStaging(files: File[]): Promise<string[]> {
  const form = new FormData()
  for (const file of files) form.append('file', file, file.name)
  const response = await directFetch('/api/uploads', '', { method: 'POST', body: form })
  if (!response.ok) throw new Error(`upload ${response.status}`)
  const body = (await response.json()) as { files?: { path: string }[] }
  return (body.files ?? []).map((f) => f.path)
}

export function useProjects() {
  return useQuery({
    queryKey: projectsKey,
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
    retry: false,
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
