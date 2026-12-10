import { describe, expect, it } from 'vitest'

import { chatHint, chatPhase, composerActions, dmPhase, groupPhase, hasInput } from '../src/features/chat/composer-actions'

const base = { working: false, canStop: true, hasInput: false, sending: false }

describe('which buttons the chat input shows', () => {
  it('idle and empty: send only, and it cannot be pressed', () => {
    expect(composerActions(base)).toEqual({ stop: false, sendDisabled: true })
  })

  it('idle with something to send: send can be pressed', () => {
    expect(composerActions({ ...base, hasInput: true })).toEqual({ stop: false, sendDisabled: false })
  })

  it('working and empty: stop beside a send that cannot be pressed', () => {
    expect(composerActions({ ...base, working: true })).toEqual({ stop: true, sendDisabled: true })
  })

  it('working with something to send: stop stays and send can be pressed', () => {
    expect(composerActions({ ...base, working: true, hasInput: true })).toEqual({ stop: true, sendDisabled: false })
  })

  it('working where nothing can be stopped: no stop', () => {
    expect(composerActions({ ...base, working: true, canStop: false, hasInput: true }).stop).toBe(false)
  })

  it('sending locks send; a chat that cannot send locks it too', () => {
    expect(composerActions({ ...base, hasInput: true, sending: true }).sendDisabled).toBe(true)
    expect(composerActions({ ...base, hasInput: true, canSend: false }).sendDisabled).toBe(true)
  })

  it('counts text, attachments and page extras as something to send', () => {
    expect(hasInput('  ')).toBe(false)
    expect(hasInput('好', 0, 0)).toBe(true)
    expect(hasInput('', 1)).toBe(true)
    expect(hasInput('', 0, 0, 2)).toBe(true)
  })
})

describe('which hint the empty input shows', () => {
  it('main chat and side chat follow the work; waiting for an answer is its own state', () => {
    const idle = chatHint(chatPhase({ working: false, asking: false, fresh: false }), '另外做件事')
    const working = chatHint(chatPhase({ working: true, asking: false, fresh: false }), '另外做件事')
    const asking = chatHint(chatPhase({ working: false, asking: true, fresh: false }), '另外做件事')
    expect(new Set([idle, working, asking]).size).toBe(3)
  })

  it('a side chat that has not run yet carries its own line', () => {
    expect(chatHint(chatPhase({ working: false, asking: false, fresh: true }), '另外做件事')).toBe('另外做件事')
  })

  it('a private chat picks by who is answering, the person ahead of the lulu', () => {
    const all = { peerTakeover: false, agentFirst: false, humanAsked: false, takeover: false }
    expect(dmPhase(all)).toBe('idle')
    expect(dmPhase({ ...all, takeover: true })).toBe('takeover')
    expect(dmPhase({ ...all, takeover: true, humanAsked: true })).toBe('humanAsked')
    expect(dmPhase({ ...all, peerTakeover: true, humanAsked: true })).toBe('peerReplying')
    expect(dmPhase({ ...all, peerTakeover: true, agentFirst: true })).toBe('agentReplying')
  })

  it('a group is either open or paused', () => {
    expect(groupPhase(false)).toBe('idle')
    expect(groupPhase(true)).toBe('paused')
  })
})
