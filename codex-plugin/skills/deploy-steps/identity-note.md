<!-- cli-plugin/plugin/skills/deploy-steps/identity-note.md -->

# Reading the visitor from KottonCloud's identity note

KottonCloud's gate signs visitors in before any request reaches the app, including when public signup is enabled. Private apps also require an invite or approval. The app never handles sign-in. Instead, every request carries a short-lived note from the gate:

- Header `Doorway-Identity`: an ES256 JWT with a `kid` in its header.
- Claims: `iss` = `https://signin.kottoncloud.ai`, `aud` = the app's host (its URL without `https://`), `sub` = the visitor's stable ID, `email`, `iat`, and `exp` (60 seconds after `iat`).
- Public keys: `https://<app host>/__doorway/jwks.json`, which needs no sign-in. Keep the key set for at most 10 minutes, and fetch it again when a note names a `kid` it doesn't have (at most every 30 seconds). A key KottonCloud drops then stops working within 10 minutes.
- `doorway_status` returns these values as `identity_note` once the app is ready.

The gate removes any `Doorway-Identity` header a visitor sends, so a valid note always comes from KottonCloud. Still check the signature, issuer, audience and expiry on every request, and treat a missing or bad note as "not signed in" (401). `/health` needs no note.

## Node.js

Copy [doorway-identity.mjs](doorway-identity.mjs) into the app and call it per request:

```js
import { visitor } from './doorway-identity.mjs';

const who = await visitor(req);           // {sub, email} or null
if (!who) { res.writeHead(401).end(); return; }
```

Set `DOORWAY_APP_HOST` to the app's host on the Procfile's `web` line: its URL without `https://`, which `doorway_status` also returns as `identity_note.audience`. Without it, a request with no note counts as one local visitor, which is what you want on the laptop. On the VM every request carries a note, so a missing setting turns everyone away (401) instead of mixing people up.

## Python

Copy [doorway_identity.py](doorway_identity.py) into the app. It needs PyJWT with its crypto extra (`pip install "PyJWT[crypto]==2.15.1"`), which verifies ES256 and keeps the key set for 10 minutes:

```python
import os
from doorway_identity import identity_checker

APP_HOST = os.environ.get("DOORWAY_APP_HOST")                # set on the VM by the Procfile's web line
check = identity_checker(APP_HOST) if APP_HOST else None      # once, at startup

def visitor(headers):                                         # {"sub", "email"} or None: answer 401
    if check:
        return check(headers)
    # On the laptop, no setting: the one local visitor. A note here means the setting is missing on the VM.
    if headers.get("Doorway-Identity") or headers.get("doorway-identity"):
        return None
    return {"sub": "local", "email": "you@localhost"}

who = visitor(request.headers)
```

The helper itself has no laptop mode, so the app gives the local visitor itself, as above: the Node helper does the same.

## Per-person data

When the app stores personal data, key it by `sub`, never by email (an email can be reassigned). For a JSON-file app, one file per person under `DATA_DIR`, named from a hash of `sub`, keeps people apart. For SQLite, add an `owner_sub` column to every table that holds personal rows and filter every query by it.

## Cookies

If the app sets its own cookies, name them with the `__Host-` prefix and set `Secure; HttpOnly; SameSite=Lax; Path=/` with no `Domain`. Never set a cookie for the whole apps domain.
