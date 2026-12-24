#!/bin/sh
grep -q '"name": "cache"' services.json && grep -q '"port": 6379' services.json && grep -q '"enabled": true' services.json && grep -q '"timeout": 30' services.json
