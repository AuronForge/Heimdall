from __future__ import annotations

import json
import os
import time
from typing import Any

import httpx
import jwt
import pytest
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

GATEWAY_URL = os.environ.get("HEIMDALL_GATEWAY_URL", "http://localhost:8080").rstrip("/")
RESOURCE_URL = "https://minerva.auronforge.ai/mcp"


class _LocalTestJWKClient(PyJWKClient):
    """PyJWKClient local para validar assinatura JWT no fluxo MCP Auth de teste."""

    def __init__(self, jwks_uri: str, jwk_dict: dict[str, Any]) -> None:
        super().__init__(jwks_uri)
        self._jwk = PyJWK.from_dict(jwk_dict)

    def get_signing_key_from_jwt(self, token: str) -> PyJWK:
        header = jwt.get_unverified_header(token)
        if header.get("kid") != self._jwk.key_id:
            raise jwt.PyJWKClientError("Unknown kid")
        return self._jwk


@pytest.fixture(scope="module")
def test_rsa_keypair() -> tuple[rsa.RSAPrivateKey, dict[str, Any]]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "py-e2e-kid-1"
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, public_jwk


@pytest.mark.asyncio
async def test_zitadel_discovery_and_jwks_live() -> None:
    """Valida discovery OIDC real e JWKS no gateway Zitadel (http://localhost:8080)."""
    async with httpx.AsyncClient(timeout=10.0) as http:
        disc_resp = await http.get(f"{GATEWAY_URL}/.well-known/openid-configuration")
        assert disc_resp.status_code == 200
        discovery = disc_resp.json()

        assert discovery["issuer"].startswith("http")
        assert discovery["authorization_endpoint"].endswith("/oauth/v2/authorize")
        assert discovery["token_endpoint"].endswith("/oauth/v2/token")
        assert discovery["jwks_uri"].endswith("/oauth/v2/keys")

        jwks_resp = await http.get(f"{GATEWAY_URL}/oauth/v2/keys")
        assert jwks_resp.status_code == 200
        jwks = jwks_resp.json()
        assert isinstance(jwks.get("keys"), list)
        assert len(jwks["keys"]) > 0


@pytest.mark.asyncio
async def test_sdk_python_rfc9728_and_mcp_auth_flow(
    test_rsa_keypair: tuple[rsa.RSAPrivateKey, dict[str, Any]],
) -> None:
    """Valida metadados RFC 9728 + fluxo MCP Auth (FastAPI + FastMCP) integrado ao issuer real."""
    private_key, public_jwk = test_rsa_keypair

    # 1. Busca discovery real do Zitadel para configurar o HeimdallClient
    async with httpx.AsyncClient(timeout=10.0) as http:
        disc_resp = await http.get(f"{GATEWAY_URL}/.well-known/openid-configuration")
        assert disc_resp.status_code == 200
        discovery = disc_resp.json()

    issuer = discovery["issuer"].rstrip("/")
    jwks_uri = discovery["jwks_uri"]
    token_endpoint = discovery["token_endpoint"]

    async with HeimdallClient(
        module_id="minerva",
        issuer_url=issuer,
        heimdall_api_url=issuer,
        resource_url=RESOURCE_URL,
        jwks_uri=jwks_uri,
        token_endpoint=token_endpoint,
        jwks_client=_LocalTestJWKClient(jwks_uri, public_jwk),
    ) as client:
        # 2. Valida metadados RFC 9728 apontando para o issuer real do Zitadel
        metadata = client.protected_resource_metadata()
        assert metadata["resource"] == RESOURCE_URL
        assert metadata["authorization_servers"] == [issuer]
        assert metadata["bearer_methods_supported"] == ["header"]
        assert "openid" in metadata["scopes_supported"]

        www_auth = client.www_authenticate_header()
        assert (
            www_auth
            == 'Bearer resource_metadata="https://minerva.auronforge.ai/.well-known/oauth-protected-resource"'
        )

        # 3. Fluxo FastAPI + RFC 9728 route + require_module
        app = FastAPI()
        register_mcp_metadata_route(app, client)

        @app.get("/mcp/tools")
        async def list_tools(ctx: AuthContext = Depends(require_module(client))) -> dict[str, Any]:
            return {"org_id": ctx.org_id, "user_id": ctx.user_id, "modules": ctx.modules}

        now = int(time.time())
        minerva_jwt = jwt.encode(
            {
                "iss": issuer,
                "sub": "user_py_e2e_1",
                "iat": now,
                "exp": now + 300,
                "urn:zitadel:iam:org:id": "org_empresa_a",
                "urn:zitadel:iam:org:project:roles": {
                    "module:minerva": {"org_empresa_a": "empresa-a.auronforge.ai"}
                },
                "scope": "openid profile email minerva:publish",
            },
            private_key,
            algorithm="RS256",
            headers={"kid": public_jwk["kid"]},
        )
        ultron_only_jwt = jwt.encode(
            {
                "iss": issuer,
                "sub": "user_py_e2e_2",
                "iat": now,
                "exp": now + 300,
                "urn:zitadel:iam:org:id": "org_empresa_b",
                "urn:zitadel:iam:org:project:roles": {
                    "module:ultron": {"org_empresa_b": "empresa-b.auronforge.ai"}
                },
            },
            private_key,
            algorithm="RS256",
            headers={"kid": public_jwk["kid"]},
        )

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://mcp-test") as test_http:
            # 3.1 Endpoint RFC 9728
            meta_resp = await test_http.get("/.well-known/oauth-protected-resource")
            assert meta_resp.status_code == 200
            assert meta_resp.json()["authorization_servers"] == [issuer]

            # 3.2 Requisição sem token retorna 401 com WWW-Authenticate RFC 9728
            unauth_resp = await test_http.get("/mcp/tools")
            assert unauth_resp.status_code == 401
            assert "resource_metadata=" in unauth_resp.headers["www-authenticate"]

            # 3.3 Token sem entitlement do módulo minerva retorna 403
            forb_resp = await test_http.get(
                "/mcp/tools", headers={"Authorization": f"Bearer {ultron_only_jwt}"}
            )
            assert forb_resp.status_code == 403

            # 3.4 Token com entitlement do módulo minerva retorna 200
            ok_resp = await test_http.get(
                "/mcp/tools", headers={"Authorization": f"Bearer {minerva_jwt}"}
            )
            assert ok_resp.status_code == 200
            assert ok_resp.json() == {
                "org_id": "org_empresa_a",
                "user_id": "user_py_e2e_1",
                "modules": ["minerva"],
            }

        # 4. Fluxo HeimdallMCPAuth (FastMCP / ASGI)
        mcp_auth = HeimdallMCPAuth(client)
        assert mcp_auth.metadata()["authorization_servers"] == [issuer]

        ctx = await mcp_auth.authenticate_headers({"Authorization": f"Bearer {minerva_jwt}"})
        assert ctx.user_id == "user_py_e2e_1"
        assert ctx.org_id == "org_empresa_a"
        assert "minerva" in ctx.modules

        with pytest.raises(HeimdallForbiddenError):
            await mcp_auth.authenticate_headers({"Authorization": f"Bearer {ultron_only_jwt}"})

        with pytest.raises(HeimdallUnauthorizedError) as exc_info:
            await mcp_auth.authenticate_headers({})
        assert "oauth-protected-resource" in (exc_info.value.www_authenticate or "")
