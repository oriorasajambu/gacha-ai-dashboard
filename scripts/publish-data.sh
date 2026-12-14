#!/usr/bin/env bash
# scripts/publish-data.sh DATA_DIR MESSAGE
#
# Publishes DATA_DIR as the `data` branch: one fresh commit with no parent, so the branch never grows a
# history of old Parquet files. Before the push, the branch's previous tip is tagged `data-backup`; the
# tag stays on it until the next publish succeeds and moves it on. The push is guarded by a lease on
# the previous tip, so two publishes at once can never overwrite each other: the second fails and its
# run can be re-run.
#
# Run from a checkout of this repository with push rights (in CI, the workflow's GITHUB_TOKEN).
# REMOTE (default origin) and DATA_BRANCH (default data) can be overridden.
set -euo pipefail

data_dir=${1:?give the data directory}
message=${2:?give a commit message}
remote=${REMOTE:-origin}
branch=${DATA_BRANCH:-data}
tag=${BACKUP_TAG:-data-backup}

[ -f "$data_dir/runs/index.json" ] || [ -d "$data_dir/needs_fixing" ] || {
  echo "publish-data: $data_dir holds neither runs/index.json nor needs_fixing/; nothing to publish" >&2
  exit 1
}

data_dir=$(cd "$data_dir" && pwd)
index=$(mktemp)
trap 'rm -f "$index"' EXIT

# Build the tree from the data directory alone, with a throwaway index, so the main checkout's own
# index and working tree are never touched. A .git inside the data directory is skipped by git itself.
rm -f "$index"
GIT_INDEX_FILE=$index git --work-tree="$data_dir" add --all -- .
tree=$(GIT_INDEX_FILE=$index git write-tree)
commit=$(git -c user.name="${GIT_AUTHOR_NAME:-gacha-ai-bench}" -c user.email="${GIT_AUTHOR_EMAIL:-gacha-ai-bench@users.noreply.github.com}" \
  commit-tree "$tree" -m "$message")

previous=$(git ls-remote "$remote" "refs/heads/$branch" | cut -f1)
if [ -n "$previous" ]; then
  git fetch --quiet --no-tags "$remote" "$previous"
  git push --quiet --force "$remote" "$previous:refs/tags/$tag"
fi
git push --quiet --force-with-lease="refs/heads/$branch:$previous" "$remote" "$commit:refs/heads/$branch"
echo "publish-data: $branch is now $commit${previous:+ (previous tip $previous kept as tag $tag)}"
