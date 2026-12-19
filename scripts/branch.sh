#!/usr/bin/env bash
# The branch of the images, for action.yml. Each run replaces the branch, so it must be ours:
# absent, or one commit without a parent and with our message. Anything else is somebody's work.
#
#   branch.sh check   fails when the branch is not ours
#   branch.sh push    checks again, then replaces it, only if it is still what was checked
#
# Reads BRANCH, WORKFLOW_BRANCH, PUSH_TOKEN, HIGHR_OUT, GITHUB_SERVER_URL, GITHUB_REPOSITORY.
set -euo pipefail

MESSAGE='Update Highr widgets'
remote="${HIGHR_REMOTE:-$GITHUB_SERVER_URL/$GITHUB_REPOSITORY.git}"

fail() {
  echo "::error::$1"
  exit 1
}

case "$BRANCH" in
  '' | -* | main | master | "$WORKFLOW_BRANCH")
    fail 'The images need a branch of their own: each run replaces it.' ;;
esac
git check-ref-format "refs/heads/$BRANCH" || fail 'The branch input is not a branch name.'

# The token goes to git in its environment: a command line can be read by other programs.
auth=$(printf 'x-access-token:%s' "$PUSH_TOKEN" | base64 | tr -d '\n')
echo "::add-mask::$auth"
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0=http.extraheader
export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $auth"
export GIT_TERMINAL_PROMPT=0

seen=$(git ls-remote "$remote" "refs/heads/$BRANCH" | cut -f1)
if [ -n "$seen" ]; then
  look=$(mktemp -d)
  git init -q "$look"
  git -C "$look" fetch -q --depth 2 "$remote" "$seen"
  parents=$(git -C "$look" log -1 --format=%P FETCH_HEAD)
  subject=$(git -C "$look" log -1 --format=%s FETCH_HEAD)
  rm -rf "$look"
  if [ -n "$parents" ] || [ "$subject" != "$MESSAGE" ]; then
    fail 'The branch for the images holds other work, and a run would erase it. Choose another name for the branch input.'
  fi
fi

if [ "${1:-}" = push ]; then
  cd "$HIGHR_OUT"
  git init -q -b "$BRANCH"
  git add .
  git -c user.name='github-actions[bot]' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit -q -m "$MESSAGE"
  git push -q "--force-with-lease=refs/heads/$BRANCH:$seen" "$remote" "HEAD:refs/heads/$BRANCH"
fi
