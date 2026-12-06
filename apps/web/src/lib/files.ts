/** Dot-directories (`.work`, agent scratch) only show with step details on. */
export function filesListQuery(path: string, showHidden: boolean): { path: string; hidden?: string } {
  return showHidden ? { path, hidden: '1' } : { path }
}
