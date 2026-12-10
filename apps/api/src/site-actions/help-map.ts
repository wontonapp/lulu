/** Every published action needs a help page; the contract test compares both directions. */
export const ACTION_HELP: Record<string, string[]> = {
  'post /api/mint/orders': ['/help/mint-character', '/help/mint-potion'],
  'post /api/mint/orders/{id}/confirm': ['/help/mint-character', '/help/mint-potion'],
  'post /api/mint/orders/{id}/abandon': ['/help/mint-character', '/help/mint-potion'],
  'post /api/mint/items/{id}/list': ['/help/shop'],
  'post /api/mint/items/{id}/delist': ['/help/shop'],
  'post /api/mint/items/{id}/buy': ['/help/shop'],
  'post /api/mint/items/{id}/operator': ['/help/shop'],
  'post /api/mint/items/{id}/freeze': ['/help/shop'],
  'post /api/mint/items/{id}/unfreeze': ['/help/shop'],
  'post /api/schedules': ['/help/scheduled'],
  'patch /api/schedules/{id}': ['/help/scheduled'],
  'delete /api/schedules/{id}': ['/help/scheduled'],
  'get /api/contacts': ['/help/friends'],
  'get /api/dms': ['/help/friends'],
  'get /api/groups': ['/help/groups'],
  'get /api/mint/pets': ['/help/lulu', '/help/appearance', '/help/potions'],
}
