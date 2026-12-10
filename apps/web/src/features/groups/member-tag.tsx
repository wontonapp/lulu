/** A word after a member's name (我, 群主): the name gives way on a narrow screen, the tag never wraps or gets cut. */
export function MemberTag({ children }: { children: string }) {
  return <span className="shrink-0 rounded bg-muted px-1.5 text-[11px] leading-5 whitespace-nowrap text-muted-foreground">{children}</span>
}
