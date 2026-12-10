import { FolderPlus } from '@/components/icons'
import { useState } from 'react'
import { Link } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeader } from '@/components/page-header'
import { RailShell } from '@/features/agents/rail-shell'
import { useProjects } from '@/features/tasks/queries'
import { useNavigate } from 'react-router'

import { NewProjectDialog } from './project-dialogs'
import { ProjectIcon } from './project-icon'

export function ProjectsPage() {
  const projects = useProjects()
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const list = projects.data ?? []

  return (
    <RailShell>
    <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
      <PageHeader title="项目">
        <Button variant="ghost" size="sm" className="h-8 gap-1.5" onClick={() => setCreating(true)}>
          <FolderPlus /> 新建
        </Button>
      </PageHeader>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {projects.isPending && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        )}
        {projects.isError && <ErrorState error={projects.error} onRetry={() => void projects.refetch()} compact />}
        {projects.isSuccess && list.length === 0 && (
          <p className="px-1 py-6 text-sm text-muted-foreground">还没有项目。</p>
        )}
        {list.map((project) => (
          <Link key={project.id} to={`/projects/${project.id}`} className="flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-muted">
            <ProjectIcon icon={project.icon} color={project.color} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{project.name}</span>
              <span className="block text-[11px] text-muted-foreground">
                {project.role === 'read' ? '仅查看' : `${project.taskCount ?? 0} 个任务`}
              </span>
            </span>
          </Link>
        ))}
      </div>
      <NewProjectDialog open={creating} onOpenChange={setCreating} onCreated={(id) => navigate(`/projects/${id}`)} />
    </div>
    </RailShell>
  )
}
