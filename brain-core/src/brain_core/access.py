"""Cloudflare Access in front of brain-core: JWT check and request gate.

Requests that come through the Cloudflare Tunnel carry a `Cf-Access-Jwt-Assertion`
header signed by Access. cloudflared already checks it at the edge of the tunnel
(`access.required`), and brain-core checks it again here, so a mistake in the
Cloudflare settings alone cannot open the vault.

The gate:
- `/api/*` (the JSON API the Worker calls) always needs a valid Access JWT. If
  Access is not configured, the API answers 404: closed by default.
- everything else (the `/mcp` endpoint used over an SSH tunnel) refuses any
  request that came through Cloudflare, so the tunnel can only reach `/api`.
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from dataclasses import dataclass

import jwt
from starlette.concurrency import run_in_threadpool

# Headers Cloudflare adds to proxied requests.
CLOUDFLARE_HEADERS = (b"cf-ray", b"cf-connecting-ip", b"cf-access-jwt-assertion")


class AccessDenied(Exception):
    pass


@dataclass
class AccessVerifier:
    """Checks an Access JWT: RS256 signature from the team's keys, audience,
    issuer, expiry and, if set, the service token client id (`common_name`)."""

    team_domain: str  # e.g. "myteam.cloudflareaccess.com"
    audience: str  # the Access application's AUD tag
    client_id: str | None = None  # service token client id the Worker uses
    key_for: Callable[[str], object] | None = None  # tests inject keys here

    def __post_init__(self) -> None:
        self.team_domain = self.team_domain.removeprefix("https://").strip("/")
        self.issuer = f"https://{self.team_domain}"
        if self.key_for is None:
            client = jwt.PyJWKClient(f"{self.issuer}/cdn-cgi/access/certs", cache_keys=True, lifespan=3600)
            self.key_for = lambda token: client.get_signing_key_from_jwt(token).key

    def verify(self, token: str) -> dict:
        try:
            claims = jwt.decode(
                token,
                self.key_for(token),
                algorithms=["RS256"],
                audience=self.audience,
                issuer=self.issuer,
                leeway=30,
                options={"require": ["exp", "iat", "iss", "aud"]},
            )
        except Exception as e:  # bad signature, expired, wrong audience, key fetch failed...
            raise AccessDenied(f"invalid Access token: {type(e).__name__}") from None
        if self.client_id and claims.get("common_name") != self.client_id:
            raise AccessDenied("Access token is not from the expected service token")
        return claims


def verifier_from_env() -> AccessVerifier | None:
    """SECOND_BRAIN_ACCESS_TEAM_DOMAIN + SECOND_BRAIN_ACCESS_AUD turn the API on;
    SECOND_BRAIN_ACCESS_CLIENT_ID (optional) pins it to the Worker's service token."""
    team = os.environ.get("SECOND_BRAIN_ACCESS_TEAM_DOMAIN", "").strip()
    aud = os.environ.get("SECOND_BRAIN_ACCESS_AUD", "").strip()
    if not team or not aud:
        return None
    client_id = os.environ.get("SECOND_BRAIN_ACCESS_CLIENT_ID", "").strip() or None
    return AccessVerifier(team, aud, client_id)


class AccessGate:
    """Pure ASGI middleware applying the rules in the module docstring."""

    def __init__(self, app, verifier: AccessVerifier | None):
        self.app = app
        self.verifier = verifier

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers") or [])
        path = scope.get("path", "")
        if path == "/api" or path.startswith("/api/"):
            if self.verifier is None:
                return await _deny(send, 404, "not found")
            token = headers.get(b"cf-access-jwt-assertion", b"").decode("latin-1")
            if not token:
                return await _deny(send, 401, "missing Access token")
            try:
                await run_in_threadpool(self.verifier.verify, token)
            except AccessDenied as e:
                return await _deny(send, 403, str(e))
        elif any(h in headers for h in CLOUDFLARE_HEADERS):
            return await _deny(send, 403, "this endpoint is local only")
        return await self.app(scope, receive, send)


async def _deny(send, status: int, message: str) -> None:
    body = json.dumps({"error": message}).encode()
    await send({"type": "http.response.start", "status": status,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
    await send({"type": "http.response.body", "body": body})
