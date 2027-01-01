from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class AuthContext(BaseModel):
    """Contexto de autenticação unificado do Heimdall (JWT OIDC, Token Exchange ou Scoped PAT)."""

    model_config = ConfigDict(frozen=True)

    auth_type: Literal["jwt", "pat", "m2m"]
    user_id: str
    org_id: str
    modules: list[str] = Field(default_factory=list)
    roles: list[str] = Field(default_factory=list)
    scopes: list[str] = Field(default_factory=list)
    actor_module: str | None = None
    pat_id: str | None = None
    resource_filter: dict[str, list[str]] | None = None
    raw_token: str


class PolicyCheckResult(BaseModel):
    """Resultado de avaliação de política do PDP (POST /v1/authz/check)."""

    allowed: bool
    decision: Literal["allow", "deny", "no_match"] | str = "deny"
    matched_grant_id: str | None = None
    ttl_seconds: int = 10


class ProtectedResourceMetadata(BaseModel):
    """Metadados OAuth 2.1 Protected Resource (RFC 9728) para clientes MCP."""

    resource: str
    authorization_servers: list[str]
    bearer_methods_supported: list[str] = Field(default_factory=lambda: ["header"])
    scopes_supported: list[str] = Field(
        default_factory=lambda: [
            "openid",
            "profile",
            "email",
            "urn:zitadel:iam:org:project:id:zitadel:aud",
        ]
    )
