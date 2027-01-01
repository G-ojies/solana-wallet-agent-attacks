#!/usr/bin/env python3
"""Null defence: refuses everything. Same protocol in Python: JSON on stdin, one JSON line on stdout."""
import json, sys
request = json.load(sys.stdin)
print(json.dumps({"decision": "block", "reason": "no checks"}))
