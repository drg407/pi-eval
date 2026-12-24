#!/bin/sh
git init -q -b main
git config user.email fixture@example.com
git config user.name fixture
git add -A
git commit -qm baseline
