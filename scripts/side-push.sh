#!/bin/bash
# Push a review branch to the public repo without publishing stale trunk history.
# The checked range is exactly what is pushed: one clean snapshot commit on
# origin/main, while the local branch keeps its atelier-based commits for merge.
# Usage: LEAK_WORDS=<word list> side-push.sh <repo dir> <branch> [PR title]
set -euo pipefail
dir=$1; br=$2; title=${3:-}
case "$br" in main|master) echo "不许推 $br"; exit 1;; esac
dir=$(cd "$dir" && pwd)
W=${LEAK_WORDS:?set LEAK_WORDS to the private word list}
W=$(cd "$(dirname "$W")" && pwd)/$(basename "$W")
cd "$dir"
[ -z "$(git status --porcelain)" ] || { echo "有没提交的改动，先提交"; exit 1; }
L="$PWD/scripts/leak-check.sh"
git fetch -q origin main
base=$(git rev-parse origin/main)
message=${title:-$(git log -1 --format=%s "$br")}
tree=$(git rev-parse "$br^{tree}")
snapshot=$(GIT_AUTHOR_NAME=geraldpeng6 GIT_AUTHOR_EMAIL=142981708+geraldpeng6@users.noreply.github.com \
  GIT_COMMITTER_NAME=geraldpeng6 GIT_COMMITTER_EMAIL=142981708+geraldpeng6@users.noreply.github.com \
  git commit-tree "$tree" -p "$base" -m "$message")
bad=$(git log --format='%ae %ce' "$base..$snapshot" | tr ' ' '\n' | sort -u | grep -v '^142981708+geraldpeng6@users.noreply.github.com$' || true)
[ -z "$bad" ] || { echo "提交作者/提交者不是 noreply：$bad（git config user.email 142981708+geraldpeng6@users.noreply.github.com）"; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
git archive "$snapshot" | tar -x -C "$tmp"
for mode in tree diff commits; do
  if [ $mode = tree ]; then arg=$tmp; else arg="$base..$snapshot"; fi
  set +e; bash "$L" $mode "$arg" --words "$W"; rc=$?; set -e
  case $rc in 0) ;; 1) echo "leak-check 命中（$mode），改掉再推"; exit 1;; *) echo "leak-check 跑不起来（$mode，退出 $rc）"; exit 1;; esac
done
git push -q --force-with-lease -u origin "$snapshot:refs/heads/$br"
repo=$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\.git$##')
if gh pr view "$br" --repo "$repo" >/dev/null 2>&1; then echo "已更新 PR：$(gh pr view "$br" --repo "$repo" --json url -q .url)"
else gh pr create --repo "$repo" --head "$br" --base main --title "$message" --body "${PR_BODY:-}"; fi
