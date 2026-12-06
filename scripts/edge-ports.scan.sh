#!/bin/sh
# Inside the edge-ports check container (host pid namespace, SYS_PTRACE): print
# "<hex address>:<hex port> <pid> <cmdline>" for each LISTEN socket of the given
# decimal ports whose owning process can be found. /proc/net/tcp is the only
# source that also shows root-owned sockets without root on the host.
set -eu
hex=""
for port in "$@"; do hex="$hex,$(printf '%04X' "$port")"; done
hex="$hex,"
: >/tmp/listen
for file in /proc/net/tcp /proc/net/tcp6; do
  [ -r "$file" ] || continue
  awk -v hex="$hex" 'NR > 1 && $4 == "0A" {
    n = split($2, part, ":")
    if (index(hex, "," part[n] ",") == 0) next
    print $10, $2
  }' "$file"
done >/tmp/listen
# One pass over every fd: socket inode -> pid. BusyBox readlink takes one file.
: >/tmp/owner
for fd in /proc/[0-9]*/fd/*; do
  link=$(readlink "$fd" 2>/dev/null) || continue
  case $link in
    "socket:["*"]")
      inode=${link#socket:[}
      printf '%s %s\n' "${inode%]}" "${fd#/proc/}"
      ;;
  esac
done >/tmp/owner
while read -r inode local; do
  hit=$(grep -m1 "^$inode " /tmp/owner) || continue
  path=${hit#* }
  pid=${path%%/*}
  printf '%s %s %s\n' "$local" "$pid" "$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null)"
done </tmp/listen
