import { files } from './files.js'
import { pages } from './pages.js'
import { pets } from './pets.js'
import type { SourceProvider } from './types.js'

export const defaultProviders: SourceProvider[] = [files, pets, pages]
export type { Source, SourceProvider } from './types.js'
