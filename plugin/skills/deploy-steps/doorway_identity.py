"""cli-plugin/plugin/skills/deploy-steps/doorway_identity.py

Who is this visitor? Check the identity note Doorway's gate adds to every request it lets in.
The note is the Doorway-Identity header: an ES256 JWT from https://signin.kottoncloud.ai whose audience is
this app's own host. Never trust any other header, cookie or query parameter for identity.

Needs PyJWT with its crypto extra:  pip install "PyJWT[crypto]==2.15.1"

    import os
    from doorway_identity import identity_checker
    visitor = identity_checker(os.environ["DOORWAY_APP_HOST"])   # the app's address without https://
    who = visitor(request.headers)                               # {"sub": ..., "email": ...} or None

DOORWAY_APP_HOST is set on the VM only (the Procfile's web line): identity-note.md shows how an app runs on a laptop.
"""
import jwt

ISSUER = "https://signin.kottoncloud.ai"


def identity_checker(app_host: str, issuer: str = ISSUER, jwks_url: str | None = None):
    # The gate serves its public keys on every app's own host, with no sign-in. The client keeps the whole key set
    # for 10 minutes, so a key the gate drops is refused within 10 minutes. A note naming a key the set doesn't
    # have fetches it again, at most once every 30 seconds, so made-up key IDs can't make it fetch on every
    # request. No per-key cache (cache_keys): in PyJWT 2.15.1 it never expires, so a dropped key stayed trusted
    # until the app restarted.
    jwks = jwt.PyJWKClient(jwks_url or f"https://{app_host}/__doorway/jwks.json",
                           lifespan=600, cooldown_duration=30, timeout=5)

    def visitor(headers):
        note = headers.get("Doorway-Identity") or headers.get("doorway-identity")
        if not note:
            return None
        try:
            key = jwks.get_signing_key_from_jwt(note).key
            claims = jwt.decode(note, key, algorithms=["ES256"], issuer=issuer, audience=app_host, leeway=10,
                                options={"require": ["exp", "iat", "iss", "aud", "sub", "email"]})
        except jwt.PyJWTError:
            return None  # missing, forged, expired or for another app: treat as nobody
        return {"sub": claims["sub"], "email": claims["email"]}

    return visitor
