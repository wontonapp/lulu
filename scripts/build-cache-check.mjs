import { execFileSync } from 'node:child_process'
import { globSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const tsc = path.join(root, 'node_modules/.bin/tsc')
const configs = globSync(['apps/*/tsconfig*.json', 'packages/*/tsconfig*.json'], { cwd: root }).sort()
if (configs.length === 0) throw new Error('no tsconfig files found')

for (const relative of configs) {
  const options = JSON.parse(execFileSync(tsc, ['--showConfig', '-p', relative], { encoding: 'utf8', cwd: root })).compilerOptions
  if (options.noEmit === true || (options.incremental !== true && options.composite !== true)) continue
  if (options.outDir === undefined) throw new Error(`${relative}: emitting config has no outDir`)
  const config = path.resolve(root, relative)
  const out = path.resolve(path.dirname(config), options.outDir)
  const info = path.resolve(path.dirname(config), options.tsBuildInfoFile ?? 'tsconfig.tsbuildinfo')
  if (!info.startsWith(`${out}${path.sep}`)) {
    throw new Error(`${relative}: tsBuildInfoFile ${info} is outside outDir ${out}`)
  }
}
