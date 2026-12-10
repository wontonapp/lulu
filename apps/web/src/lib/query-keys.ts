// Query keys shared by the event stream and the feature hooks. Keeping them in
// a tiny module stops `UserEvents` from pulling every data hook into the entry.
export const overviewKey = ['agent-overview'] as const
export const contactsKey = ['contacts'] as const
export const dmsKey = ['dms'] as const
export const groupsKey = ['groups'] as const
export const notificationsKey = ['notifications'] as const
export const petsKey = ['pets', 'pets'] as const
export const potionsKey = ['pets', 'potions'] as const
export const creditsKey = ['pets', 'credits'] as const
export const tasksKey = ['tasks'] as const
export const styleKey = ['speech-style'] as const
