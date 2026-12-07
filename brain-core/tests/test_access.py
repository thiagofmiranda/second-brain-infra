"""Cloudflare Access gate and the Worker's JSON API."""

from __future__ import annotations

import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from starlette.testclient import TestClient

from brain_core.access import AccessDenied, AccessVerifier
from brain_core.server import http_app

TEAM = "team.example.test"
AUD = "aud-tag-123"
CLIENT_ID = "worker-client.access"
BASE = "http://127.0.0.1:8710"


@pytest.fixture(scope="module")
def keys():
    good = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return good, other


def token(key, **over) -> str:
    now = int(time.time())
    claims = {"iss": f"https://{TEAM}", "aud": [AUD], "iat": now, "exp": now + 300,
              "common_name": CLIENT_ID, "type": "app"}
    claims.update(over)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, key, algorithm="RS256")


def auth(key, **over) -> dict:
    return {"Cf-Access-Jwt-Assertion": token(key, **over)}


@pytest.fixture
def verifier(keys):
    return AccessVerifier(TEAM, AUD, CLIENT_ID, key_for=lambda t: keys[0].public_key())


@pytest.fixture
def client(brain, verifier):
    with TestClient(http_app(brain, verifier=verifier), base_url=BASE) as c:
        yield c


# ---------------------------------------------------------------- verifier

def test_verifier_accepts_good_token(verifier, keys):
    assert verifier.verify(token(keys[0]))["common_name"] == CLIENT_ID


@pytest.mark.parametrize("over", [
    {"aud": ["someone-else"]},
    {"iss": "https://evil.example.test"},
    {"exp": int(time.time()) - 600},
    {"common_name": "another-token"},
    {"exp": None},
])
def test_verifier_refuses_bad_claims(verifier, keys, over):
    with pytest.raises(AccessDenied):
        verifier.verify(token(keys[0], **over))


def test_verifier_refuses_wrong_key_and_hs256(verifier, keys):
    with pytest.raises(AccessDenied):
        verifier.verify(token(keys[1]))
    forged = jwt.encode({"iss": f"https://{TEAM}", "aud": AUD, "iat": 1, "exp": 2**31,
                         "common_name": CLIENT_ID}, "s" * 32, algorithm="HS256")
    with pytest.raises(AccessDenied):
        verifier.verify(forged)


# ---------------------------------------------------------------- gate

def test_api_needs_a_valid_token(client, keys):
    assert client.get("/api/health").status_code == 401
    assert client.get("/api/health", headers=auth(keys[1])).status_code == 403
    r = client.get("/api/health", headers=auth(keys[0]))
    assert r.status_code == 200 and r.json()["ok"] is True


def test_api_is_closed_without_access_config(brain, keys):
    with TestClient(http_app(brain, verifier=None), base_url=BASE) as c:
        assert c.get("/api/health", headers=auth(keys[0])).status_code == 404


def test_mcp_refuses_requests_through_cloudflare(client, keys):
    for headers in ({"Cf-Ray": "abc"}, {"Cf-Connecting-Ip": "203.0.113.1"}, auth(keys[0])):
        assert client.post("/mcp", headers=headers, json={}).status_code == 403


def test_mcp_still_reachable_locally(client):
    r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}},
        headers={"Accept": "application/json, text/event-stream"})
    assert r.status_code == 200


# ---------------------------------------------------------------- API

def test_api_tools(client, keys, vault):
    h = auth(keys[0])
    r = client.post("/api/search", headers=h, json={"query": "sqlite", "limit": 2}).json()
    assert r["result"][0]["path"] == "wiki/concepts/sqlite.md"
    text = client.post("/api/read", headers=h, json={"note": "SQLite"}).json()["result"]
    assert "Small embedded database" in text
    assert client.post("/api/facts", headers=h, json={"entity": "garden"}).json()["result"]
    assert "links_out" in client.post("/api/neighbors", headers=h, json={"note": "index"}).json()["result"]
    r = client.post("/api/capture", headers=h, json={"text": "idea from the phone", "source": "test"})
    assert r.status_code == 200 and (vault / r.json()["result"]["saved"]).is_file()


def test_api_rejects_bad_input(client, keys):
    h = auth(keys[0])
    assert client.post("/api/search", headers=h, json={}).status_code == 400
    assert client.post("/api/search", headers=h, content=b"not json").status_code == 400
    assert client.post("/api/read", headers=h, json={"note": "../../etc/passwd"}).status_code == 400
    assert client.post("/api/capture", headers=h, json={"text": "x" * 20_001}).status_code == 400


def test_api_read_only_has_no_writes(brain, verifier, keys):
    with TestClient(http_app(brain, read_only=True, verifier=verifier), base_url=BASE) as c:
        assert c.post("/api/capture", headers=auth(keys[0]), json={"text": "x"}).status_code in (404, 405)
        assert c.post("/api/delete", headers=auth(keys[0]),
                      json={"note": "wiki/concepts/sqlite.md", "confirm": True}).status_code in (404, 405)


def test_api_delete(client, keys, vault):
    h = auth(keys[0])
    note = "wiki/concepts/sqlite.md"
    # confirm must be the JSON true, not a truthy string
    for confirm in (None, "true", 1):
        assert client.post("/api/delete", headers=h, json={"note": note, "confirm": confirm}).status_code == 400
    assert (vault / note).is_file()
    r = client.post("/api/delete", headers=h, json={"note": note, "confirm": True}).json()["result"]
    assert r["moved_to"] == f".trash/{note}" and not (vault / note).exists()
    assert note not in client.get("/api/paths", headers=h).json()["paths"]


def test_mirror_pages_through_every_note(client, keys):
    h = auth(keys[0])
    seen, cursor = [], None
    for _ in range(20):
        params = {"limit": 3} | ({"after": cursor} if cursor else {})
        page = client.get("/api/mirror", headers=h, params=params).json()
        seen += [n["path"] for n in page["notes"]]
        cursor = page["next"]
        if page["done"]:
            break
    paths = client.get("/api/paths", headers=h).json()["paths"]
    assert sorted(seen) == paths and len(set(seen)) == len(seen)
    notes = client.get("/api/mirror", headers=h, params={"limit": 200}).json()["notes"]
    assert any(n["path"].startswith("raw/") and not n["trusted"] for n in notes)


def test_graph_route(client, keys):
    assert client.get("/api/graph").status_code in (401, 403)
    data = client.get("/api/graph", headers=auth(keys[0])).json()
    assert data["version"] == 2 and data["nodes"] and data["communities"]
    # Titles and analyses only: no note text leaves home through this route.
    assert not any("content" in n or "text" in n for n in data["nodes"])
