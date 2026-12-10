import { describe, expect, it } from 'vitest'

import { notificationPath, notificationTarget, notificationTargetId, type NotificationTarget } from '../src/notifications.js'

const CASES: [NotificationTarget, string | null][] = [
  [{ type: 'main' }, '/'],
  [{ type: 'main', messageId: 'b1' }, '/?bubble=b1'],
  [{ type: 'side', taskId: 't1' }, '/side/t1'],
  [{ type: 'task', taskId: 't1' }, '/t/t1'],
  [{ type: 'dm', taskId: 'd1' }, '/dm/d1'],
  [{ type: 'group', groupId: 'g1' }, '/group/g1'],
  [{ type: 'group_settings', groupId: 'g1' }, '/group/g1/settings'],
  [{ type: 'contacts' }, '/contacts'],
  [{ type: 'messages' }, '/messages'],
  [{ type: 'schedule', scheduleId: 's1' }, '/scheduled/s1'],
  [{ type: 'quota' }, '/settings/quota'],
  [{ type: 'mint_order', orderId: 'o1' }, '/pets/mint/o1'],
  [{ type: 'pet', petId: 'p1' }, '/pets/p1'],
  [{ type: 'potions' }, '/pets?tab=potions'],
  [{ type: 'pets' }, '/pets'],
  [{ type: 'machine', machineId: 'm1' }, '/pets/machines/m1'],
  [{ type: 'transfers' }, '/pets/transfers'],
  [{ type: 'bounties' }, '/bounties'],
  [{ type: 'bounty', bountyId: 'b1' }, '/bounties/b1'],
  [{ type: 'bounty', bountyId: 'b1', outcome: 'half' }, '/bounties/b1'],
  [{ type: 'admin_bounty', bountyId: 'b1' }, '/admin/bounties/b1'],
  [{ type: 'none' }, null],
]

describe('notification targets', () => {
  it.each(CASES)('maps %o', (target, path) => {
    expect(notificationPath(target)).toBe(path)
  })

  it.each(CASES)('round-trips %o', (target) => {
    const id = notificationTargetId(target)
    const type = target.type
    const back = notificationTarget(type, id)
    expect(back).toEqual(target)
  })

  it('keeps old bounty ids and drops empty ones', () => {
    expect(notificationTarget('bounty', 'b1')).toEqual({ type: 'bounty', bountyId: 'b1' })
    expect(notificationTarget('bounty', '#half')).toEqual({ type: 'none' })
    expect(notificationTargetId({ type: 'bounty', bountyId: 'b1' })).toBe('b1')
  })

  it('falls back to the list for unknown stored types', () => {
    expect(notificationTarget('mint_draft', null)).toEqual({ type: 'none' })
    expect(notificationTarget('group', null)).toEqual({ type: 'none' })
  })
})
