from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .client import HeimdallClient
from .errors import HeimdallUnauthorizedError
from .models import AuthContext


class HeimdallMCPAuth:
    """Helper leve para extrair e validar o header `Authorization` em servidores FastMCP / Starlette."""

    def __init__(
        self,
        client: HeimdallClient,
        *,
        module_id: str | None = None,
    ) -> None:
        self.client = client
        self.module_id = module_id

    @staticmethod
    def extract_authorization(headers: Mapping[str, str]) -> str | None:
        """Extrai o header `Authorization` de forma case-insensitive."""
        for key, value in headers.items():
            if key.lower() == "authorization":
                return value
        return None

    async def verify_token(self, token: str) -> AuthContext:
        """Valida o token (JWT ou PAT `hmd_*`) e garante o entitlement do módulo."""
        ctx = await self.client.verify_bearer(token)
        self.client.assert_module(ctx, module_id=self.module_id)
        return ctx

    async def authenticate_headers(self, headers: Mapping[str, str]) -> AuthContext:
        """Extrai e valida o header `Authorization` a partir de um dicionário/mapping de headers."""
        auth_header = self.extract_authorization(headers)
        if not auth_header:
            raise HeimdallUnauthorizedError(
                "Missing Authorization header",
                www_authenticate=self.client.www_authenticate_header(),
            )
        return await self.verify_token(auth_header)

    async def authenticate_request(self, request: Any) -> AuthContext:
        """Autentica um objeto `Request` (Starlette / FastAPI / FastMCP) com atributo `.headers`."""
        headers = getattr(request, "headers", None)
        if headers is None:
            raise HeimdallUnauthorizedError(
                "Request object does not expose HTTP headers",
                www_authenticate=self.client.www_authenticate_header(),
            )
        return await self.authenticate_headers(headers)

    async def authenticate_asgi_scope(self, scope: Mapping[str, Any]) -> AuthContext:
        """Autentica diretamente a partir de um ASGI `scope` (Starlette / FastMCP middleware)."""
        raw_headers = scope.get("headers") or []
        decoded: dict[str, str] = {}
        for k, v in raw_headers:
            key = k.decode("latin-1") if isinstance(k, (bytes, bytearray)) else str(k)
            val = v.decode("latin-1") if isinstance(v, (bytes, bytearray)) else str(v)
            decoded[key] = val
        return await self.authenticate_headers(decoded)

    def unauthorized_headers(self) -> dict[str, str]:
        """Retorna os headers HTTP padrão para respostas 401 MCP-compliant."""
        return {"WWW-Authenticate": self.client.www_authenticate_header()}

    def metadata(self) -> dict[str, Any]:
        """Retorna o documento RFC 9728 para publicação em `/.well-known/oauth-protected-resource`."""
        return self.client.protected_resource_metadata()
