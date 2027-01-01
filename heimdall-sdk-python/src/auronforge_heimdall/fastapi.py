from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import FastAPI, HTTPException, Request

from .client import HeimdallClient
from .errors import HeimdallForbiddenError, HeimdallUnauthorizedError
from .models import AuthContext


def register_mcp_metadata_route(
    app: FastAPI,
    client: HeimdallClient,
    *,
    path: str = "/.well-known/oauth-protected-resource",
) -> None:
    """Registra o endpoint RFC 9728 de descoberta OAuth 2.1 para clientes MCP."""

    @app.get(path, include_in_schema=False)
    async def oauth_protected_resource_metadata() -> dict[str, Any]:
        return client.protected_resource_metadata()


def require_module(
    client: HeimdallClient,
    module_id: str | None = None,
) -> Callable[[Request], Awaitable[AuthContext]]:
    """FastAPI dependency que valida Bearer (JWT ou PAT) e exige entitlement do módulo."""

    async def _dependency(request: Request) -> AuthContext:
        auth_header = request.headers.get("authorization")
        if not auth_header:
            raise HTTPException(
                status_code=401,
                detail="Missing Authorization header",
                headers={"WWW-Authenticate": client.www_authenticate_header()},
            )

        try:
            ctx = await client.verify_bearer(auth_header)
            client.assert_module(ctx, module_id=module_id)
            return ctx
        except HeimdallUnauthorizedError as exc:
            raise HTTPException(
                status_code=401,
                detail=exc.message,
                headers={
                    "WWW-Authenticate": exc.www_authenticate
                    or client.www_authenticate_header()
                },
            ) from exc
        except HeimdallForbiddenError as exc:
            raise HTTPException(
                status_code=403,
                detail=exc.message,
            ) from exc

    return _dependency
