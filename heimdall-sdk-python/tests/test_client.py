from __future__ import annotations

import json
import time
from typing import Any
from urllib.parse import parse_qs

import httpx
import jwt
import pytest
import respx
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI
from jwt import PyJWK, PyJWKClient

from auronforge_heimdall import (
    AuthContext,
    HeimdallClient,
    HeimdallForbiddenError,
    HeimdallMCPAuth,
    HeimdallUnauthorizedError,
)
from auronforge_heimdall.fastapi import register_mcp_metadata_route, require_module

ISSUER_URL = "https://auth.auronforge.ai"
HEIMDALL_API_URL = "https://auth.auronforge.ai"
RESOURCE_URL = "https://minerva.auronforge.ai/mcp"


class _StaticJWKClient(PyJWKClient):
    """PyJWKClient de teste que retorna a chave pública RSA gerada em memória."""

    def __init__(self, jwk_dict: dict[str, Any]) -> None:
        super().__init__(f"{ISSUER_URL}/oauth/v2/keys")
        self._jwk = PyJWK.from_dict(jwk_dict)

    def get_signing_key_from_jwt(self, token: str) -> PyJWK:
        header = jwt.get_unverified_header(token)
        if header.get("kid") != self._jwk.key_id:
            raise jwt.PyJWKClientError("Unknown kid")
        return self._jwk


@pytest.fixture(scope="module")
def rsa_keypair() -> tuple[rsa.RSAPrivateKey, dict[str, Any]]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "test-kid-1"
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, public_jwk


def _sign_jwt(
    private_key: rsa.RSAPrivateKey,
    payload: dict[str, Any],
    *,
    kid: str = "test-kid-1",
) -> str:
    return jwt.encode(payload, private_key, algorithm="RS256", headers={"kid": kid})


def _make_client(
    public_jwk: dict[str, Any],
    *,
    module_id: str = "minerva",
    client_id: str | None = "svc_minerva",
    client_secret: str | None = "secret_minerva",
    m2m_token: str | None = "m2m_static_token",
) -> HeimdallClient:
    return HeimdallClient(
        module_id=module_id,
        issuer_url=ISSUER_URL,
        heimdall_api_url=HEIMDALL_API_URL,
        resource_url=RESOURCE_URL,
        client_id=client_id,
        client_secret=client_secret,
        m2m_token=m2m_token,
        jwks_client=_StaticJWKClient(public_jwk),
    )


@pytest.mark.asyncio
async def test_verify_jwt_extracts_zitadel_claims_and_actor(
    rsa_keypair: tuple[rsa.RSAPrivateKey, dict[str, Any]],
) -> None:
    private_key, public_jwk = rsa_keypair
    now = int(time.time())
    token = _sign_jwt(
        private_key,
        {
            "iss": ISSUER_URL,
            "sub": "user_294810",
            "iat": now,
            "exp": now + 300,
            "urn:zitadel:iam:org:id": "org_empresa_a",
            "urn:zitadel:iam:org:project:roles": {
                "module:minerva": {"org_empresa_a": "empresa-a.auronforge.ai"},
                "module:ultron": {"org_empresa_a": "empresa-a.auronforge.ai"},
                "minerva:editor": {"org_empresa_a": "empresa-a.auronforge.ai"},
            },
            "scope": "openid profile email minerva:publish",
            "act": {"sub": "svc_ultron"},
        },
    )

    async with _make_client(public_jwk) as client:
        ctx = await client.verify_bearer(f"Bearer {token}")
        assert ctx.auth_type == "jwt"
        assert ctx.user_id == "user_294810"
        assert ctx.org_id == "org_empresa_a"
        assert ctx.modules == ["minerva", "ultron"]
        assert "minerva:editor" in ctx.roles
        assert ctx.scopes == ["openid", "profile", "email", "minerva:publish"]
        assert ctx.actor_module == "svc_ultron"
        assert ctx.raw_token == token

        client.assert_module(ctx, "minerva")
        with pytest.raises(HeimdallForbiddenError):
            client.assert_module(ctx, "chronos")


@pytest.mark.asyncio
async def test_verify_jwt_fallback_org_id_and_expired_error(
    rsa_keypair: tuple[rsa.RSAPrivateKey, dict[str, Any]],
) -> None:
    private_key, public_jwk = rsa_keypair
    now = int(time.time())

    valid_token = _sign_jwt(
        private_key,
        {
            "iss": ISSUER_URL,
            "sub": "user_fallback",
            "org_id": "org_personal_1",
            "modules": ["minerva"],
            "iat": now,
            "exp": now + 300,
        },
    )
    expired_token = _sign_jwt(
        private_key,
        {
            "iss": ISSUER_URL,
            "sub": "user_expired",
            "org_id": "org_personal_1",
            "iat": now - 600,
            "exp": now - 10,
        },
    )

    async with _make_client(public_jwk) as client:
        ctx = await client.verify_bearer(valid_token)
        assert ctx.org_id == "org_personal_1"
        assert ctx.modules == ["minerva"]

        with pytest.raises(HeimdallUnauthorizedError) as exc_info:
            await client.verify_bearer(expired_token)
        assert exc_info.value.status_code == 401
        assert "oauth-protected-resource" in (exc_info.value.www_authenticate or "")


@pytest.mark.asyncio
@respx.mock
async def test_verify_pat_introspect_and_cache(
    rsa_keypair: tuple[rsa.RSAPrivateKey, dict[str, Any]],
) -> None:
    _, public_jwk = rsa_keypair
    pat_token = "hmd_live_9f8a2c_supersecretvalue1234567890"

    route = respx.post(f"{HEIMDALL_API_URL}/v1/pats/introspect").mock(
        return_value=httpx.Response(
            200,
            json={
                "active": True,
                "pat_id": "pat_b19d",
                "user_id": "user_294810",
                "org_id": "org_empresa_a",
                "modules": ["minerva"],
                "roles": ["module:minerva"],
                "scopes": ["minerva:read", "minerva:publish"],
                "resource_filter": {"minerva:project": ["proj_x"]},
                "expires_at": "2099-01-30T17:00:00Z",
            },
        )
    )

    async with _make_client(public_jwk) as client:
        ctx1 = await client.verify_bearer(pat_token)
        ctx2 = await client.verify_bearer(pat_token)

        assert route.call_count == 1
        assert ctx1 == ctx2
        assert ctx1.auth_type == "pat"
        assert ctx1.pat_id == "pat_b19d"
        assert ctx1.org_id == "org_empresa_a"
        assert ctx1.resource_filter == {"minerva:project": ["proj_x"]}

        sent_body = json.loads(route.calls[0].request.content)
        assert sent_body == {"token": pat_token, "target_module": "minerva"}
        assert route.calls[0].request.headers["authorization"] == "Bearer m2m_static_token"


@pytest.mark.asyncio
@respx.mock
async def test_pat_resource_filter_blocks_unauthorized_project_and_assert_can(
    rsa_keypair: tuple[rsa.RSAPrivateKey, dict[str, Any]],
) -> None:
    _, public_jwk = rsa_keypair
    ctx = AuthContext(
        auth_type="pat",
        user_id="user_294810",
        org_id="org_empresa_a",
        modules=["minerva"],
        roles=["module:minerva"],
        scopes=["minerva:publish"],
        pat_id="pat_b19d",
        resource_filter={"minerva:project": ["proj_x"]},
        raw_token="hmd_live_9f8a2c_secret",
    )

    authz_route = respx.post(f"{HEIMDALL_API_URL}/v1/authz/check").mock(
        side_effect=[
            httpx.Response(
                200,
                json={
                    "allowed": True,
                    "decision": "allow",
                    "matched_grant_id": "grant-1",
                    "ttl_seconds": 10,
                },
            ),
            httpx.Response(
                200,
                json={
                    "allowed": False,
                    "decision": "deny",
                    "matched_grant_id": None,
                    "ttl_seconds": 10,
                },
            ),
        ]
    )

    async with _make_client(public_jwk) as client:
        # Projeto fora do resource_filter do PAT deve ser negado localmente sem chamar PDP
        assert await client.can(ctx, "project", "proj_y", "publish") is False
        assert authz_route.call_count == 0
        with pytest.raises(HeimdallForbiddenError):
            await client.assert_can(ctx, "project", "proj_y", "publish")
        assert authz_route.call_count == 0

        # Projeto dentro do resource_filter consulta o PDP e permite
        await client.assert_can(ctx, "project", "proj_x", "publish")
        assert authz_route.call_count == 1
        req_body = json.loads(authz_route.calls[0].request.content)
        assert req_body == {
            "org_id": "org_empresa_a",
            "user_id": "user_294810",
            "module_id": "minerva",
            "resource_type": "project",
            "resource_id": "proj_x",
            "action": "publish",
        }

        # Ação negada pelo PDP lança HeimdallForbiddenError
        with pytest.raises(HeimdallForbiddenError):
            await client.assert_can(ctx, "project", "proj_x", "admin")
        assert authz_route.call_count == 2


@pytest.mark.asyncio
@respx.mock
async def test_m2m_token_and_rfc8693_token_exchange(
    rsa_keypair: tuple[rsa.RSAPrivateKey, dict[str, Any]],
) -> None:
    _, public_jwk = rsa_keypair

    token_route = respx.post(f"{ISSUER_URL}/oauth/v2/token").mock(
        side_effect=[
            httpx.Response(
                200,
                json={"access_token": "m2m_token_abc", "token_type": "Bearer", "expires_in": 300},
            ),
            httpx.Response(
                200,
                json={
                    "access_token": "exchanged_token_xyz",
                    "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
                    "token_type": "Bearer",
                    "expires_in": 120,
                },
            ),
        ]
    )

    async with _make_client(public_jwk, m2m_token=None) as client:
        tok1 = await client.get_m2m_token(scopes=["heimdall:pdp"])
        tok2 = await client.get_m2m_token(scopes=["heimdall:pdp"])
        assert tok1 == "m2m_token_abc"
        assert tok2 == "m2m_token_abc"
        assert token_route.call_count == 1

        exchanged = await client.exchange_token(
            subject_token="user_jwt_123",
            target_module="minerva",
            target_audience="https://minerva.auronforge.ai/mcp",
            scopes=["minerva:publish"],
        )
        assert exchanged == "exchanged_token_xyz"
        assert token_route.call_count == 2

        form = parse_qs(token_route.calls[1].request.content.decode("utf-8"))
        assert form["grant_type"] == ["urn:ietf:params:oauth:grant-type:token-exchange"]
        assert form["subject_token"] == ["user_jwt_123"]
        assert form["subject_token_type"] == ["urn:ietf:params:oauth:token-type:access_token"]
        assert form["audience"] == ["https://minerva.auronforge.ai/mcp"]
        assert form["scope"] == ["minerva:publish"]
        assert form["client_id"] == ["svc_minerva"]


def test_rfc9728_protected_resource_metadata_and_www_authenticate(
    rsa_keypair: tuple[rsa.RSAPrivateKey, dict[str, Any]],
) -> None:
    _, public_jwk = rsa_keypair
    client = _make_client(public_jwk)

    metadata = client.protected_resource_metadata()
    assert metadata == {
        "resource": "https://minerva.auronforge.ai/mcp",
        "authorization_servers": ["https://auth.auronforge.ai"],
        "bearer_methods_supported": ["header"],
        "scopes_supported": [
            "openid",
            "profile",
            "email",
            "urn:zitadel:iam:org:project:id:zitadel:aud",
        ],
    }

    header = client.www_authenticate_header()
    assert (
        header
        == 'Bearer resource_metadata="https://minerva.auronforge.ai/.well-known/oauth-protected-resource"'
    )


@pytest.mark.asyncio
async def test_fastapi_helpers_and_fastmcp_auth(
    rsa_keypair: tuple[rsa.RSAPrivateKey, dict[str, Any]],
) -> None:
    private_key, public_jwk = rsa_keypair
    now = int(time.time())

    minerva_jwt = _sign_jwt(
        private_key,
        {
            "iss": ISSUER_URL,
            "sub": "user_1",
            "urn:zitadel:iam:org:id": "org_a",
            "urn:zitadel:iam:org:project:roles": {"module:minerva": {}},
            "iat": now,
            "exp": now + 300,
        },
    )
    ultron_only_jwt = _sign_jwt(
        private_key,
        {
            "iss": ISSUER_URL,
            "sub": "user_2",
            "urn:zitadel:iam:org:id": "org_b",
            "urn:zitadel:iam:org:project:roles": {"module:ultron": {}},
            "iat": now,
            "exp": now + 300,
        },
    )

    async with _make_client(public_jwk) as client:
        app = FastAPI()
        register_mcp_metadata_route(app, client)

        @app.get("/artifacts")
        async def list_artifacts(ctx: AuthContext = Depends(require_module(client))) -> dict[str, str]:
            return {"org_id": ctx.org_id, "user_id": ctx.user_id}

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
            meta_resp = await http.get("/.well-known/oauth-protected-resource")
            assert meta_resp.status_code == 200
            assert meta_resp.json()["resource"] == RESOURCE_URL

            unauth_resp = await http.get("/artifacts")
            assert unauth_resp.status_code == 401
            assert "resource_metadata=" in unauth_resp.headers["www-authenticate"]

            forbidden_resp = await http.get(
                "/artifacts", headers={"Authorization": f"Bearer {ultron_only_jwt}"}
            )
            assert forbidden_resp.status_code == 403

            ok_resp = await http.get(
                "/artifacts", headers={"Authorization": f"Bearer {minerva_jwt}"}
            )
            assert ok_resp.status_code == 200
            assert ok_resp.json() == {"org_id": "org_a", "user_id": "user_1"}

        # FastMCP helper
        mcp_auth = HeimdallMCPAuth(client)
        mcp_ctx = await mcp_auth.authenticate_headers({"Authorization": f"Bearer {minerva_jwt}"})
        assert mcp_ctx.user_id == "user_1"
        assert mcp_ctx.org_id == "org_a"
        assert "WWW-Authenticate" in mcp_auth.unauthorized_headers()
