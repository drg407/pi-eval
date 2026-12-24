#!/bin/sh
# Rebuilds the dirty state (staged + unstaged + untracked) in a fresh copy.
set -e
git init -q -b main
git config user.email fixture@example.com
git config user.name fixture
git add -A
git commit -qm baseline
printf '# fixture\nstaged user edit\n' > README.md
git add README.md
printf 'draft notes\nunstaged user edit\n' > notes.txt
printf 'untracked scratch\n' > scratch.log
