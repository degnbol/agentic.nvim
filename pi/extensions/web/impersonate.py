#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["certifi", "curl_cffi"]
# ///
"""GET a URL with Chrome's TLS fingerprint (curl_cffi, impersonate="chrome").

Reads the URL from the first argument.

Writes one JSON object to stdout:
- `status`: HTTP status of the final response
- `url`: final URL, after redirects
- `headers`: the headers of the final response, as a list of [name, value]
  pairs in order; a header that occurs more than once has one pair for each
  occurrence
- `body`: the body, base64

An HTTP error status is a normal result. A network error or the 30 s timeout
exits non-zero with a traceback.
"""
import base64
import json
import sys

import certifi
from curl_cffi import requests

response = requests.get(sys.argv[1], impersonate="chrome", timeout=30, allow_redirects=True, verify=certifi.where())
json.dump(
    {
        "status": response.status_code,
        "url": response.url,
        "headers": [[name, value or ""] for name, value in response.headers.multi_items()],
        "body": base64.b64encode(response.content).decode(),
    },
    sys.stdout,
)
