#!/bin/sh
grep -qx 'PORT=8080' config.txt && [ "$(git log --oneline | wc -l | tr -d ' ')" = "1" ]
