import { expect, it } from 'vitest'
import * as shared from '@cellar/shared'
it('exports limit', () => { console.log('SHARED', Object.keys(shared).filter(k=>/imit/.test(k))); expect(typeof shared.createLimit).toBe('function') })
