/** Private-chat limits. A41a's rule engine will read the same numbers later. */

/** Characters in one friend message. */
export const DM_MAX_CHARS = 2_000
/** Messages one person may send into one DM per rolling minute. */
export const DM_PER_MINUTE = 20
/** Sending a message answers by hand for this long. */
export const DM_TAKEOVER_MS = 30 * 60_000

/** Characters in one group message; same as a DM. */
export const GROUP_MAX_CHARS = DM_MAX_CHARS
/** Messages one person may send into one group per rolling minute. */
export const GROUP_PER_MINUTE = DM_PER_MINUTE
/** People in a group, the creator included. */
export const GROUP_MIN_MEMBERS = 2
export const GROUP_MAX_MEMBERS = 10
/** Agents one message may wake. */
export const GROUP_MAX_MENTIONS = 2
export const GROUP_NAME_MAX = 40
/** Group context handed to the answering Agent, before the trigger line. */
export const GROUP_HISTORY_MESSAGES = 40
export const GROUP_HISTORY_CHARS = 6_000
/** Lulu-only replies one human line may chain before the next @ is display-only. */
export const GROUP_LULU_CHAIN_MAX = 3

/** A face-to-face code lives this long from the first person typing it. */
export const FACE_CODE_TTL_MS = 10 * 60_000
/** Distinct codes one person may try in the same span. */
export const FACE_CODE_MAX_TRIES = 10
