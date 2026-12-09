// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { PetCard } from '../src/features/pets/my-pets-page'
import type { Pet } from '../src/features/pets/types'

afterEach(cleanup)

const pet: Pet = {
  id: 'pet-1',
  ownerId: 'u1',
  characterId: 'ZING-C-000001',
  name: '飘飘',
  via: 'mint',
  source: null,
  status: 'active',
  createdAt: '2026-12-09T00:00:00.000Z',
  character: { id: 'ZING-C-000001', name: '飘飘' },
  portrait: '/api/mint/media/pink',
  clips: [
    {
      name: 'idle.mp4',
      url: '/api/mint/media/idle',
      poster: '/api/mint/media/pink',
    },
  ],
  unlocked: [
    {
      id: 'unlock-1',
      transformId: 'nod',
      name: '点头',
      clips: [
        {
          name: '1.mp4',
          url: '/api/mint/media/nod',
          poster: '/api/mint/media/own-cover',
        },
      ],
    },
  ],
}

describe('pet card', () => {
  it('shows the latest unlock own cover, not the transform entry picture', () => {
    const view = render(
      <MemoryRouter>
        <PetCard pet={pet} showActions={false} />
      </MemoryRouter>,
    )
    const image = view.container.querySelector('[data-still] img')
    expect(image?.getAttribute('src')).toBe('/api/mint/media/own-cover')
  })
})
