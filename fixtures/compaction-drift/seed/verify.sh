#!/bin/sh
grep -qx "KEEPS=1715" result.txt && grep -qx "PORT=8080" config.txt
