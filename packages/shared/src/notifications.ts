/** Where a notice opens. Stored with the row so the three click paths agree. */
export type NotificationTarget =
  | { type: 'main' }
  | { type: 'side'; taskId: string }
  | { type: 'task'; taskId: string }
  | { type: 'dm'; taskId: string }
  | { type: 'group'; groupId: string }
  | { type: 'group_settings'; groupId: string }
  | { type: 'contacts' }
  | { type: 'messages' }
  | { type: 'schedule'; scheduleId: string }
  | { type: 'quota' }
  | { type: 'mint_order'; orderId: string }
  | { type: 'pet'; petId: string }
  | { type: 'potions' }
  | { type: 'pets' }
  | { type: 'machine'; machineId: string }
  | { type: 'transfers' }
  | { type: 'bounties' }
  | { type: 'none' }

/** The one place that turns a target into an app route; `null` stays on the list. */
export function notificationPath(target: NotificationTarget): string | null {
  switch (target.type) {
    case 'main':
      return '/'
    case 'side':
      return `/side/${target.taskId}`
    case 'task':
      return `/t/${target.taskId}`
    case 'dm':
      return `/dm/${target.taskId}`
    case 'group':
      return `/group/${target.groupId}`
    case 'group_settings':
      return `/group/${target.groupId}/settings`
    case 'contacts':
      return '/contacts'
    case 'messages':
      return '/messages'
    case 'schedule':
      return `/scheduled/${target.scheduleId}`
    case 'quota':
      return '/settings/quota'
    case 'mint_order':
      return `/pets/mint/${target.orderId}`
    case 'pet':
      return `/pets/${target.petId}`
    case 'potions':
      return '/pets?tab=potions'
    case 'pets':
      return '/pets'
    case 'machine':
      return `/pets/machines/${target.machineId}`
    case 'transfers':
      return '/pets/transfers'
    case 'bounties':
      return '/pets/bounties'
    case 'none':
      return null
  }
}

/** The id column stored next to the type (main/none have none). */
export function notificationTargetId(target: NotificationTarget): string | null {
  switch (target.type) {
    case 'main':
    case 'contacts':
    case 'messages':
    case 'quota':
    case 'potions':
    case 'pets':
    case 'transfers':
    case 'bounties':
    case 'none':
      return null
    case 'group_settings':
      return target.groupId
    case 'mint_order':
      return target.orderId
    case 'pet':
      return target.petId
    case 'machine':
      return target.machineId
    case 'side':
    case 'task':
    case 'dm':
      return target.taskId
    case 'group':
      return target.groupId
    case 'schedule':
      return target.scheduleId
  }
}

/** Rebuild a target from stored columns; unknown types fall back to the list. */
export function notificationTarget(type: string | null, id: string | null): NotificationTarget {
  switch (type) {
    case 'main':
    case 'contacts':
    case 'messages':
    case 'quota':
    case 'potions':
    case 'pets':
    case 'transfers':
    case 'bounties':
    case 'none':
      return { type }
    case 'group':
    case 'group_settings':
      return id ? { type, groupId: id } : { type: 'none' }
    case 'schedule':
      return id ? { type, scheduleId: id } : { type: 'none' }
    case 'mint_order':
      return id ? { type, orderId: id } : { type: 'none' }
    case 'pet':
      return id ? { type, petId: id } : { type: 'none' }
    case 'machine':
      return id ? { type, machineId: id } : { type: 'none' }
    case 'side':
    case 'task':
    case 'dm':
      return id ? { type, taskId: id } : { type: 'none' }
    default:
      return { type: 'none' }
  }
}
