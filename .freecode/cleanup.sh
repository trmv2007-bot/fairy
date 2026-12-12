#!/bin/sh
# Kill leftover dev-server processes from earlier preview attempts.
# Runs as `sh /tmp/cleanup.sh`, so its own command line never matches.
pkill -9 -f '[v]ite' 2>/dev/null
sleep 1
exit 0
