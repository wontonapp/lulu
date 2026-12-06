import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'

import { HttpError } from './tasks.js'

/** Names shown to others must not pass for the platform; the badge marks real admins. */
export function assertNameAllowed(name: string): void {
  if (isReservedName(name)) throw new HttpError(400, 'invalid_input', RESERVED_NAME_HINT)
}
