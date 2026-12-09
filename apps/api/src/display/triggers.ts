/** Tools a user may bind; skill_load has its own skill trigger. Internal tools stay out. */
export const DISPLAY_TOOLS = [
  'file_list',
  'file_read',
  'file_write',
  'file_edit',
  'shell_run',
  'python_run',
  'browser_open',
  'browser_text',
  'browser_query',
  'browser_screenshot',
  'browser_viewport',
  'web_search',
  'web_fetch',
  'image_generate',
  'preview_new',
  'preview_update',
  'deliver',
  'task_dispatch',
  'schedule_create',
  'remember',
] as const

export type DisplayTool = (typeof DISPLAY_TOOLS)[number]

export function isDisplayTool(value: string): value is DisplayTool {
  return (DISPLAY_TOOLS as readonly string[]).includes(value)
}
