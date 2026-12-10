const BUILT_IN: Record<string, string> = {
  idle: '待机',
  working: '忙碌',
  happy: '开心',
  blink: '眨眼',
  sorry: '出错',
}

/** What to call a clip: the name it was given, else the built-in states, else its file name. */
export const clipLabel = (clip: { name: string; label?: string; action?: string }): string =>
  (clip.label?.trim() || clip.action?.trim() || BUILT_IN[clip.name.replace(/\.[^.]+$/, '')]) ?? clip.name
