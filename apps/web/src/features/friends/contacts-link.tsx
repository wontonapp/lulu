import { Contact } from '@/components/icons'
import { Link } from 'react-router'

import { useContacts, useDms } from './data'

/** Phone shortcut to the address book in the chat header; the desktop rail has its own. */
export function ContactsLink() {
  const contacts = useContacts()
  const dms = useDms()
  const unread = (contacts.data?.requests.length ?? 0) > 0 || (dms.data?.dms ?? []).some((thread) => thread.unread > 0)
  return (
    <Link to="/contacts" aria-label="通讯录" className="relative grid size-7 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted md:hidden">
      <Contact className="size-4" />
      {unread && <span data-testid="contacts-unread" aria-label="未读" className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-unread" />}
    </Link>
  )
}
