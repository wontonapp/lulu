/**
 * Drafts live in sessionStorage, which a browser may refuse (private mode,
 * a full quota). Then the box simply works from memory: none of these throw.
 */
export function readDraft(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

export function writeDraft(key: string, text: string): void {
  try {
    if (text) sessionStorage.setItem(key, text)
    else sessionStorage.removeItem(key)
  } catch {
    // Memory only.
  }
}
