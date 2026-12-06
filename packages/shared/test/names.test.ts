import { describe, expect, it } from 'vitest'

import { isReservedName } from '../src/names.js'

describe('isReservedName', () => {
  it.each([
    ['管理员'],
    ['admіn'],
    ['аdministrator'],
    ['管 理 员'],
    ['管理員'],
    ['ＡＤＭＩＮ'],
    ['adm1n'],
    ['аdmin'],
    ['🐾管理员🐾'],
    ['管理·员'],
    ['管\u200b理员'],
    ['ADMINISTRATOR'],
    ['超管小张'],
    ['系统部'],
    ['官方'],
    ['客服小美'],
    ['运营组'],
    ['审核员'],
    ['平台组'],
    ['噜噜官方'],
    ['Lulu 官方'],
    ['root'],
    ['official'],
    ['support'],
    ['moderator'],
    ['staff'],
    ['Lulu'],
    ['LULU'],
    ['噜噜'],
    ['群主'],
    ['通知'],
    ['安全中心'],
  ])('blocks %s', (name) => {
    expect(isReservedName(name)).toBe(true)
  })

  it.each([['群主小明'], ['小管家'], ['小明'], ['Alice'], ['周五午饭'], ['猫猫'], ['未命名角色'], ['']])('allows %s', (name) => {
    expect(isReservedName(name)).toBe(false)
  })
})
