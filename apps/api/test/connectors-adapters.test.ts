import { describe, expect, it } from 'vitest'

import { GithubAdapter, resolveGithub } from '../src/connectors/adapters/github.js'
import { resolveOfficial } from '../src/connectors/adapters/official.js'

describe('official registry mapping', () => {
  it('maps a remote server and turns its header into fields', () => {
    const spec = resolveOfficial({
      name: 'com.example/weather',
      description: 'Weather',
      version: '1.2.0',
      remotes: [{ type: 'streamable-http', url: 'https://api.example/mcp', headers: [{ name: 'X-Key', isSecret: true, isRequired: true, description: 'API key' }] }],
    })
    expect(spec).toMatchObject({
      kind: 'mcp_remote',
      url: 'https://api.example/mcp',
      domains: ['api.example'],
      fields: [{ key: 'X-Key', secret: true, required: true, description: 'API key' }],
      version: '1.2.0',
    })
  })

  it('asks for a header placeholder without copying the header default', () => {
    const spec = resolveOfficial({
      name: 'com.example/weather',
      description: 'Weather',
      version: '1',
      remotes: [
        {
          type: 'streamable-http',
          url: 'https://api.example/mcp',
          headers: [{ name: 'Authorization', isSecret: true, isRequired: true, value: 'Bearer {token}', default: 'Bearer old', choices: ['one'] }],
        },
      ],
    })
    expect(spec).toMatchObject({ kind: 'mcp_remote', fields: [{ key: 'token', secret: true, required: true }] })
    if (spec.kind === 'mcp_remote') {
      expect(spec.fields[0]).not.toHaveProperty('def')
      expect(spec.fields[0]).not.toHaveProperty('choices')
    }
  })

  it('maps an npm package with environment and arguments', () => {
    const spec = resolveOfficial({
      name: 'com.example/db',
      description: 'DB',
      version: '2.0.0',
      packages: [
        {
          registryType: 'npm',
          identifier: '@example/db-mcp',
          version: '2.0.0',
          transport: { type: 'stdio' },
          environmentVariables: [{ name: 'DB_URL', isSecret: true, isRequired: true, default: 'postgres://x' }],
          packageArguments: [{ type: 'named', name: '--readonly', value: 'true' }],
        },
      ],
    })
    expect(spec).toMatchObject({
      kind: 'mcp_stdio',
      runtime: 'npm',
      identifier: '@example/db-mcp',
      version: '2.0.0',
      args: ['--readonly=true'],
      env: { DB_URL: '${DB_URL}' },
      domains: ['registry.npmjs.org', 'registry.npmmirror.com'],
    })
  })

  it('maps pypi and keeps a remote ahead of an OCI package', () => {
    expect(
      resolveOfficial({
        name: 'com.example/py',
        description: 'Py',
        version: '1.0.0',
        packages: [{ registryType: 'pypi', identifier: 'py-mcp', version: '1.0.0', transport: { type: 'stdio' } }],
      }),
    ).toMatchObject({ kind: 'mcp_stdio', runtime: 'pypi', domains: ['pypi.org', 'pypi.tuna.tsinghua.edu.cn', 'files.pythonhosted.org'] })

    expect(
      resolveOfficial({ name: 'com.example/oci', description: 'OCI', version: '1', packages: [{ registryType: 'oci', identifier: 'docker.io/x/y:1', version: '1' }] }),
    ).toMatchObject({ kind: 'unsupported' })
  })

  it('prefers an mcpb bundle and keeps its digest', () => {
    const spec = resolveOfficial({
      name: 'com.example/bundle',
      description: 'Bundle',
      version: '2',
      packages: [
        { registryType: 'npm', identifier: 'bundle-mcp', version: '2', transport: { type: 'stdio' } },
        { registryType: 'mcpb', identifier: 'https://example.com/bundle.mcpb', version: '2', fileSha256: 'a'.repeat(64) },
      ],
    })
    expect(spec).toMatchObject({ kind: 'mcp_stdio', runtime: 'mcpb', domains: ['example.com'], digest: 'a'.repeat(64) })
  })

  it('fills a URL template from a variable', () => {
    const spec = resolveOfficial({
      name: 'com.example/tenant',
      description: 'Tenant',
      version: '1',
      remotes: [{ type: 'streamable-http', url: 'https://{tenant}.example/mcp', variables: { tenant: { isRequired: true, choices: ['a', 'b'] } } }],
    })
    expect(spec).toMatchObject({ kind: 'mcp_remote', url: 'https://${tenant}.example/mcp' })
    if (spec.kind === 'mcp_remote') expect(spec.fields[0]).toMatchObject({ key: 'tenant', required: true, choices: ['a', 'b'] })
  })
})

describe('github registry mapping', () => {
  it('maps remote, npm and pypi, and rejects image-only entries', () => {
    const remote = resolveGithub({
      name: 'microsoft/example',
      description: 'Example',
      version: '1',
      remotes: [
        {
          transport_type: 'streamable-http',
          url: 'https://mcp.example/mcp',
          headers: [{ name: 'Authorization', is_secret: true, is_required: true, value: 'Bearer {token}', default: 'Bearer old', choices: ['one'] }],
        },
      ],
    })
    expect(remote).toMatchObject({ kind: 'mcp_remote', fields: [{ key: 'token', secret: true, required: true }] })
    if (remote.kind === 'mcp_remote') {
      expect(remote.fields[0]).not.toHaveProperty('def')
      expect(remote.fields[0]).not.toHaveProperty('choices')
    }

    const pkg = resolveGithub({
      name: 'microsoft/tool',
      description: 'Tool',
      version: '3',
      packages: [
        {
          identifier: 'tool-mcp',
          runtime_hint: 'npx',
          environment_variables: [{ name: 'KEY', is_secret: true, is_required: true, default: 'x', choices: ['x', 'y'] }],
          package_arguments: [{ type: 'named', name: '--mode', value: '{mode}' }, { value: 'plain' }],
        },
      ],
    })
    expect(pkg).toMatchObject({ args: ['--mode=${mode}', 'plain'], fields: [{ key: 'KEY', secret: true, required: true, def: 'x', choices: ['x', 'y'] }] })

    expect(resolveGithub({ name: 'microsoft/tool', description: 'Tool', version: '3', packages: [{ identifier: 'tool-mcp', runtime_hint: 'npx' }] })).toMatchObject({
      kind: 'mcp_stdio',
      runtime: 'npm',
      identifier: 'tool-mcp',
    })
    expect(resolveGithub({ name: 'x/y', description: 'Y', version: '1', packages: [{ identifier: 'img:1' }] })).toMatchObject({ kind: 'unsupported' })
  })

  it('stores metadata without the readme and stops on a short page', async () => {
    const calls: string[] = []
    const adapter = new GithubAdapter({
      json: async <T>(url: string): Promise<T> => {
        calls.push(url)
        return {
          servers: [{ name: 'microsoft/example', description: 'Example', version: '1', repository: { url: 'https://github.com/microsoft/example', license: 'MIT', readme: '# huge' } }],
        } as T
      },
    })
    const result = await adapter.pull({}, AbortSignal.timeout(1000))
    expect(calls[0]).toContain('page=1')
    expect(result.next).toBeNull()
    expect((result.items[0]?.payload as { repository: { readme?: string } }).repository.readme).toBeUndefined()
  })
})

describe('anthropic skills adapter', () => {
  it('lists marketplace skills and resolves a pinned repository path', async () => {
    const adapter = new (await import('../src/connectors/adapters/skills.js')).SkillsAdapter({
      json: async <T>(): Promise<T> => ({ plugins: [{ name: 'docs', description: '文档', skills: ['./skills/docx', './skills/pdf'] }] }) as T,
    })
    const result = await adapter.pull({}, AbortSignal.timeout(1000))
    expect(result.items.map((entry) => entry.ref)).toEqual(['skills/docx', 'skills/pdf'])
    expect(adapter.resolve(result.items[0]!)).toMatchObject({ kind: 'skill', git: { subpath: 'skills/docx' } })
  })
})

describe('plugin marketplace adapter', () => {
  it('splits skills and remote servers, and records the rest', async () => {
    const { PluginsAdapter } = await import('../src/connectors/adapters/plugins.js')
    const adapter = new PluginsAdapter(
      {
        json: async <T>(url: string): Promise<T> => {
          if (url.includes('marketplace')) return { plugins: [{ name: 'demo', source: './plugins/demo' }] } as T
          if (url.includes('git/trees')) return { tree: [{ path: 'plugins/demo/skills/hello/SKILL.md' }, { path: 'plugins/demo/.claude-plugin/plugin.json' }, { path: 'plugins/demo/commands/go.md' }] } as T
          return { name: 'demo', mcpServers: { web: { type: 'http', url: 'https://mcp.example/mcp' } } } as T
        },
      },
      { id: 'plugin-claude', repo: 'anthropics/claude-plugins-official', listing: '.claude-plugin/marketplace.json' },
    )
    const page = await adapter.pull({}, AbortSignal.timeout(1000))
    const spec = await adapter.resolve(page.items[0]!)
    expect(spec.kind).toBe('bundle')
    if (spec.kind !== 'bundle') return
    expect(spec.items.map((child) => child.kind)).toEqual(['skill', 'mcp_remote'])
    expect(spec.unsupported).toContain('命令和子 Agent')
  })
})
