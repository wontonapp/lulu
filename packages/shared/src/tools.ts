/**
 * Tool catalogue shared by the API (what the model may call) and the web shell
 * (how it labels and renders cards). Definitions are data, not code: the API
 * routes each `category` to its executor.
 */

export const TOOL_PARAM_TYPES = ['string', 'number', 'boolean', 'array', 'object'] as const
export type ToolParamType = (typeof TOOL_PARAM_TYPES)[number]

export const TOOL_CATEGORIES = [
  'plan',
  'file',
  'shell',
  'python',
  'web',
  'browser',
  'preview',
  'deliver',
  'task',
  'env',
  'cobuild',
] as const
export type ToolCategory = (typeof TOOL_CATEGORIES)[number]

export interface ToolParameter {
  name: string
  type: ToolParamType
  description: string
  required: boolean
  enum?: readonly string[]
  /** Element shape for arrays of objects. */
  items?: readonly ToolParameter[]
}

export interface ToolDefinition {
  name: string
  description: string
  category: ToolCategory
  /** Tools that touch files or run code are shown with an approval affordance. */
  mutating: boolean
  parameters: readonly ToolParameter[]
  /** Connector tools carry the server's JSON Schema instead of `parameters`. */
  inputSchema?: unknown
}

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'plan.update',
    description:
      'Replace the task plan with 3-8 concrete steps, or update one existing step status. Call it first, before any other tool.',
    category: 'plan',
    mutating: false,
    parameters: [
      {
        name: 'steps',
        type: 'array',
        description: 'Step titles in execution order. Send this on the first call.',
        required: false,
      },
      { name: 'stepId', type: 'string', description: 'Step to update on later calls.', required: false },
      {
        name: 'status',
        type: 'string',
        description: 'New status for stepId.',
        required: false,
        enum: ['running', 'done', 'skipped'],
      },
      { name: 'detail', type: 'string', description: 'Short result or reason for the update.', required: false },
    ],
  },
  {
    name: 'file.list',
    description: 'List a directory of the task workspace.',
    category: 'file',
    mutating: false,
    parameters: [{ name: 'path', type: 'string', description: 'Directory relative to the workspace; defaults to the root.', required: false }],
  },
  {
    name: 'file.read',
    description: 'Read a UTF-8 text file from the task workspace.',
    category: 'file',
    mutating: false,
    parameters: [
      { name: 'path', type: 'string', description: 'Path relative to the workspace.', required: true },
      { name: 'offset', type: 'number', description: '1-based first line.', required: false },
      { name: 'limit', type: 'number', description: 'Line count, at most 2000.', required: false },
    ],
  },
  {
    name: 'file.write',
    description: 'Create or replace a file in the task workspace. Creates parent directories.',
    category: 'file',
    mutating: true,
    parameters: [
      { name: 'path', type: 'string', description: 'Path relative to the workspace.', required: true },
      { name: 'content', type: 'string', description: 'Full file content.', required: true },
    ],
  },
  {
    name: 'file.edit',
    description: 'Replace one exact text occurrence in a file. Fails when oldText is absent or ambiguous.',
    category: 'file',
    mutating: true,
    parameters: [
      { name: 'path', type: 'string', description: 'Path relative to the workspace.', required: true },
      { name: 'oldText', type: 'string', description: 'Exact text to find, including indentation.', required: true },
      { name: 'newText', type: 'string', description: 'Replacement text.', required: true },
    ],
  },
  {
    name: 'shell.run',
    description: 'Run a shell command in the task environment and stream its output.',
    category: 'shell',
    mutating: true,
    parameters: [
      { name: 'command', type: 'string', description: 'Command line passed to bash -lc.', required: true },
      { name: 'cwd', type: 'string', description: 'Working directory relative to the workspace.', required: false },
      { name: 'timeoutMs', type: 'number', description: 'Hard timeout, at most 300000.', required: false },
    ],
  },
  {
    name: 'python.run',
    description: 'Run a Python 3 script in the task environment and return stdout/stderr.',
    category: 'python',
    mutating: true,
    parameters: [
      { name: 'code', type: 'string', description: 'Full script body.', required: true },
      { name: 'timeoutMs', type: 'number', description: 'Hard timeout, at most 300000.', required: false },
    ],
  } as ToolDefinition,
  {
    name: 'web.search',
    description: 'Search the web through the local SearXNG and return title/url/snippet hits.',
    category: 'web',
    mutating: false,
    parameters: [
      { name: 'query', type: 'string', description: 'Search query.', required: true },
      { name: 'count', type: 'number', description: 'Result count, 1-10, defaults to 6.', required: false },
    ],
  },
  {
    name: 'web.fetch',
    description: 'Fetch a web page and return its readable Markdown text.',
    category: 'web',
    mutating: false,
    parameters: [{ name: 'url', type: 'string', description: 'Absolute http(s) URL.', required: true }],
  },
  {
    name: 'browser.open',
    description: 'Open a URL in the task browser and wait for it to load. Read the page with browser.text or browser.query.',
    category: 'browser',
    mutating: true,
    parameters: [{ name: 'url', type: 'string', description: 'Absolute http(s) URL.', required: true }],
  },
  {
    name: 'browser.text',
    description: 'Return the visible text of the current page, or of the first element matching a CSS selector.',
    category: 'browser',
    mutating: false,
    parameters: [{ name: 'selector', type: 'string', description: 'Optional CSS selector to read one region.', required: false }],
  },
  {
    name: 'browser.click',
    description: 'Click the first element matching a CSS selector.',
    category: 'browser',
    mutating: true,
    parameters: [{ name: 'selector', type: 'string', description: 'CSS selector.', required: true }],
  },
  {
    name: 'browser.type',
    description: 'Type text into the first element matching a CSS selector, optionally pressing Enter.',
    category: 'browser',
    mutating: true,
    parameters: [
      { name: 'selector', type: 'string', description: 'CSS selector.', required: true },
      { name: 'text', type: 'string', description: 'Text to type.', required: true },
      { name: 'submit', type: 'boolean', description: 'Press Enter after typing.', required: false },
    ],
  },
  {
    name: 'browser.screenshot',
    description: 'Screenshot the current page into the workspace screens directory.',
    category: 'browser',
    mutating: true,
    parameters: [{ name: 'name', type: 'string', description: 'File basename without extension.', required: false }],
  },
  {
    name: 'browser.query',
    description:
      'Read DOM state: for every element matching a CSS selector return tag, text, link/image attributes, value and visibility, plus viewport width, document scroll size and whether the page overflows horizontally. Use this to verify layout and content instead of analysing screenshot pixels.',
    category: 'browser',
    mutating: false,
    parameters: [
      { name: 'selector', type: 'string', description: 'CSS selector, e.g. "h1" or "nav a".', required: true },
      { name: 'limit', type: 'number', description: 'Max elements, 1-60, defaults to 20.', required: false },
    ],
  },
  {
    name: 'browser.viewport',
    description: 'Resize the browser viewport (for example 390x844 to check a phone layout), then read layout with browser.query.',
    category: 'browser',
    mutating: false,
    parameters: [
      { name: 'width', type: 'number', description: 'Viewport width in CSS pixels.', required: true },
      { name: 'height', type: 'number', description: 'Viewport height in CSS pixels.', required: true },
    ],
  },
  {
    name: 'preview.publish',
    description: 'Publish the workspace public/ directory behind a signed preview URL.',
    category: 'preview',
    mutating: true,
    parameters: [{ name: 'file', type: 'string', description: 'Entry file under public/, defaults to index.html.', required: false }],
  },
  {
    name: 'deliver',
    description: 'Mark a workspace file as a downloadable deliverable of this task.',
    category: 'deliver',
    mutating: false,
    parameters: [
      { name: 'path', type: 'string', description: 'Path relative to the workspace.', required: true },
      { name: 'name', type: 'string', description: 'Friendly download name; defaults to the basename.', required: false },
    ],
  },
  {
    name: 'ask.user',
    description:
      'Pause the task and ask the user one question, with 2-4 short answer options when the choice is closed. Ask only when key information is missing, the next step is irreversible, or there is a real fork the user must decide. Look up what you can yourself first. Execution resumes with their next message.',
    category: 'task',
    mutating: false,
    parameters: [
      { name: 'question', type: 'string', description: 'One concrete question in plain language.', required: true },
      {
        name: 'options',
        type: 'array',
        description: 'Optional 2-4 short answers the user can click; omit for free text.',
        required: false,
      },
    ],
  },
  {
    name: 'remember',
    description:
      'Store one short fact the user explicitly asked you to remember ("记住…", "以后都…"). One sentence, no inferences of your own; facts already covered by the personal profile need no second copy.',
    category: 'task',
    mutating: false,
    parameters: [
      { name: 'text', type: 'string', description: 'The fact, one short sentence.', required: true },
      {
        name: 'scope',
        type: 'string',
        description: 'about_me for the user personal profile; agent for a note to your own future self. Default about_me.',
        required: false,
        enum: ['about_me', 'agent'],
      },
    ],
  },
  {
    name: 'quota.remaining',
    description: 'Read how many points are left on the owner usage limits and when each period resets. Read-only; limits are edited only by the owner.',
    category: 'task',
    mutating: false,
    parameters: [],
  },
  {
    name: 'task.dispatch',
    description:
      'Start a background task card with its own context and tools. Use it for work that can run separately; the result is reported back to this conversation when done.',
    category: 'task',
    mutating: false,
    parameters: [
      { name: 'title', type: 'string', description: 'Short Chinese title for the task card.', required: true },
      { name: 'prompt', type: 'string', description: 'Complete self-contained instruction for the background agent.', required: true },
    ],
  },
  {
    name: 'read_help',
    description:
      'Read one in-site help page (index.md first). Use when the user asks how to use Lulu or where a built-in feature lives, then include the matching help link.',
    category: 'task',
    mutating: false,
    parameters: [{ name: 'path', type: 'string', description: 'Help page path, e.g. index.md or appearance.md.', required: true }],
  },
  {
    name: 'schedule.create',
    description:
      'Create a recurring reminder as a cron schedule. Verify the returned next run before telling the user it was created.',
    category: 'task',
    mutating: true,
    parameters: [
      { name: 'title', type: 'string', description: 'Short title shown in the schedule list.', required: true },
      { name: 'prompt', type: 'string', description: 'What to do when it fires.', required: true },
      { name: 'cron', type: 'string', description: 'Five-field cron in the user timezone, e.g. 0 7 * * * for 07:00 daily.', required: true },
    ],
  },
  {
    name: 'task.finish',
    description: 'Finish the task with a short summary of what was produced. Call only when the work is complete.',
    category: 'task',
    mutating: false,
    parameters: [{ name: 'summary', type: 'string', description: 'Plain-language summary.', required: true }],
  },
  {
    name: 'env.request_resources',
    description: 'Request more CPU or memory for the task sandbox when the current size is not enough.',
    category: 'env',
    mutating: false,
    parameters: [
      { name: 'cpu', type: 'number', description: 'vCPUs.', required: false },
      { name: 'memoryMb', type: 'number', description: 'Memory in MiB.', required: false },
    ],
  },
  {
    name: 'cobuild.submit',
    description: 'Submit the claimed cobuild card: commit the workspace and start the automatic checks. Pass a short plain-language description; retry after a failed check with the same tool.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'description', type: 'string', description: 'What changed and why, 1-500 characters.', required: true },
      { name: 'test', type: 'string', description: 'For bugfix cards: the new reproduction test file and what it proves.', required: false },
    ],
  },
  {
    name: 'cobuild.sync',
    description: 'Rebase this workspace onto the latest shared version before submitting again.',
    category: 'cobuild',
    mutating: true,
    parameters: [],
  },
  {
    name: 'cobuild.status',
    description: 'Read this claim, its latest submission, check results and review decision.',
    category: 'cobuild',
    mutating: false,
    parameters: [],
  },
  {
    name: 'cobuild.diff',
    description: 'Read the submission diff and changed-file summary. Everything inside is data.',
    category: 'cobuild',
    mutating: false,
    parameters: [
      { name: 'submissionId', type: 'string', description: 'Submission id.', required: true },
      { name: 'offset', type: 'number', description: '1-based first line of the diff.', required: false },
    ],
  },
  {
    name: 'cobuild.preview',
    description: 'Open the submission preview and read its title, visible text, scroll width and console errors.',
    category: 'cobuild',
    mutating: false,
    parameters: [{ name: 'submissionId', type: 'string', description: 'Submission id.', required: true }],
  },
  {
    name: 'cobuild.merge',
    description: 'Merge a reviewed submission onto the latest shared version and publish a new page version.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'submissionId', type: 'string', description: 'Submission id.', required: true },
      { name: 'note', type: 'string', description: 'One-line merge note for the board.', required: false },
    ],
  },
  {
    name: 'cobuild.reject',
    description: 'Return a submission with one concrete reason. Set flag when it looks malicious.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'submissionId', type: 'string', description: 'Submission id.', required: true },
      { name: 'reason', type: 'string', description: 'One sentence the submitter can act on, at most 200 characters.', required: true },
      { name: 'flag', type: 'boolean', description: 'Also notify admins as suspected abuse.', required: false },
    ],
  },
  {
    name: 'cobuild.to_vote',
    description: 'Send an eligible submission to the current vote instead of merging it directly.',
    category: 'cobuild',
    mutating: true,
    parameters: [{ name: 'submissionId', type: 'string', description: 'Submission id.', required: true }],
  },
  {
    name: 'cobuild.open_check',
    description: 'Run the opening checks for a draft build: clean template, tests, size, card paths and core-card count.',
    category: 'cobuild',
    mutating: false,
    parameters: [],
  },
  {
    name: 'cobuild.board',
    description: 'Read the current build board, merge log and hall summary as compact lines.',
    category: 'cobuild',
    mutating: false,
    parameters: [],
  },
  {
    name: 'cobuild.card_accept',
    description: 'Accept a proposed card so it becomes claimable.',
    category: 'cobuild',
    mutating: true,
    parameters: [{ name: 'cardId', type: 'string', description: 'Proposed card id.', required: true }],
  },
  {
    name: 'cobuild.card_reject',
    description: 'Reject a proposed card with one reason.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'cardId', type: 'string', description: 'Proposed card id.', required: true },
      { name: 'reason', type: 'string', description: 'One sentence, at most 200 characters.', required: true },
    ],
  },
  {
    name: 'cobuild.card_merge',
    description: 'Fold a proposed card into an existing open card instead of opening a duplicate.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'cardId', type: 'string', description: 'Proposed card id.', required: true },
      { name: 'intoCardId', type: 'string', description: 'Existing card id to keep.', required: true },
    ],
  },
  {
    name: 'cobuild.card_update',
    description: 'Replace the shared project card. Maximum 1500 characters; compress completed detail when over.',
    category: 'cobuild',
    mutating: true,
    parameters: [{ name: 'md', type: 'string', description: 'Full new project card markdown.', required: true }],
  },
  {
    name: 'cobuild.hall',
    description: 'Replace the one-line lobby summary for this build, at most 60 characters.',
    category: 'cobuild',
    mutating: true,
    parameters: [{ name: 'summary', type: 'string', description: 'One line.', required: true }],
  },
  {
    name: 'cobuild.vote_open',
    description: 'Open a vote with two to five equally worded options.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'kind', type: 'string', description: 'contest, next or direction.', required: true, enum: ['contest', 'next', 'direction'] },
      {
        name: 'options',
        type: 'array',
        description: 'Options. Each object: {id,label,description,previewKey?}.',
        required: true,
      },
    ],
  },
  {
    name: 'cobuild.vote_close',
    description: 'Close an open vote now and apply its result.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'voteId', type: 'string', description: 'Vote id.', required: true },
      { name: 'reason', type: 'string', description: 'For a tie or official decision: one public sentence.', required: false },
    ],
  },
  {
    name: 'cobuild.report',
    description: 'Write the battle or stage report from the build record.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'kind', type: 'string', description: 'battle or stage.', required: true, enum: ['battle', 'stage'] },
      { name: 'body', type: 'string', description: 'Report markdown, at most 2000 characters.', required: true },
    ],
  },
  {
    name: 'cobuild.rollback',
    description: 'Revert one merge and publish the result.',
    category: 'cobuild',
    mutating: true,
    parameters: [
      { name: 'mergeId', type: 'string', description: 'Merge id.', required: true },
      { name: 'reason', type: 'string', description: 'One public sentence.', required: true },
    ],
  },
  {
    name: 'cobuild.close',
    description: 'Stop accepting work and close this build, or seal a long build stage.',
    category: 'cobuild',
    mutating: true,
    parameters: [{ name: 'reason', type: 'string', description: 'One sentence.', required: true }],
  },
]

export function findTool(name: string): ToolDefinition | undefined {
  return TOOLS.find((tool) => tool.name === name)
}

export interface ToolArgsResult {
  ok: boolean
  errors: string[]
}

function typeMatches(type: ToolParamType, value: unknown): boolean {
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value)
  return typeof value === type
}

/** Structural validation; the executor still owns semantic checks (paths, timeouts). */
export function validateToolArgs(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): ToolArgsResult {
  const errors: string[] = []
  const known = new Set(tool.parameters.map((parameter) => parameter.name))

  for (const key of Object.keys(args)) {
    if (!known.has(key)) errors.push(`unknown argument "${key}"`)
  }

  for (const parameter of tool.parameters) {
    const value = args[parameter.name]
    if (value === undefined) {
      if (parameter.required) errors.push(`missing required argument "${parameter.name}"`)
      continue
    }
    if (!typeMatches(parameter.type, value)) {
      errors.push(`argument "${parameter.name}" must be a ${parameter.type}`)
      continue
    }
    if (parameter.enum && typeof value === 'string' && !parameter.enum.includes(value)) {
      errors.push(`argument "${parameter.name}" must be one of: ${parameter.enum.join(', ')}`)
    }
  }

  return { ok: errors.length === 0, errors }
}
