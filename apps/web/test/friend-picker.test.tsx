// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FriendPicker } from '../src/features/pets/friend-picker'

const friends = [
  { userId: 'u1', name: '小明', username: 'ming', status: 'accepted' },
  { userId: 'u3', name: '李雷', username: 'lilei', status: 'accepted' },
]

vi.mock('../src/features/friends/data', () => ({
  useContacts: () => ({ data: { contacts: friends } }),
  useContactSearch: (query: string) => ({
    isSuccess: true,
    data: {
      hits:
        query === 'zhou'
          ? [{ card: { userId: 'u2', name: '周舟', username: 'zhou', description: '', image: null }, status: null, starred: false }]
          : query === '撞名'
            ? [
                { card: { userId: 'u4', name: '撞名', username: 'zhuang1', description: '', image: null }, status: null, starred: false },
                { card: { userId: 'u5', name: '撞名', username: 'zhuang2', description: '', image: null }, status: null, starred: false },
              ]
            : [],
    },
  }),
}))

afterEach(cleanup)

describe('friend picker', () => {
  it('lists friends first and stores the username on pick', () => {
    const change = vi.fn()
    render(<FriendPicker value="" onChange={change} />)
    fireEvent.focus(screen.getByRole('textbox'))
    expect(screen.getByText('小明')).toBeTruthy()
    expect(screen.getByText('李雷')).toBeTruthy()
    fireEvent.click(screen.getByText('李雷'))
    expect(change).toHaveBeenCalledWith('lilei')
  })

  it('shows the picked nickname instead of the account name', () => {
    function Host() {
      const [value, setValue] = useState('')
      return <FriendPicker value={value} onChange={setValue} />
    }
    render(<Host />)
    fireEvent.focus(screen.getByRole('textbox'))
    fireEvent.click(screen.getByText('李雷'))
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('李雷')
    expect((screen.getByRole('textbox') as HTMLInputElement).value).not.toBe('lilei')
  })

  it('confirms a non-friend username with the display name', () => {
    const change = vi.fn()
    render(<FriendPicker value="zhou" onChange={change} />)
    fireEvent.focus(screen.getByRole('textbox'))
    expect(screen.getByText('不是好友，会用「周舟」@zhou。')).toBeTruthy()
    fireEvent.click(screen.getByText('周舟'))
    expect(change).toHaveBeenCalledWith('zhou')
  })

  it('asks to pick when a display name matches several people', () => {
    render(<FriendPicker value="撞名" onChange={() => {}} />)
    fireEvent.focus(screen.getByRole('textbox'))
    expect(screen.getByText('有几个人叫这个名字，点一个选用户名。')).toBeTruthy()
    expect(screen.getAllByText('@zhuang1')).toHaveLength(1)
    expect(screen.getAllByText('@zhuang2')).toHaveLength(1)
  })
})
