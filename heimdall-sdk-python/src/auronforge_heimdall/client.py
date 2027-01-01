from __future__ import annotations

import asyncio
import hashlib
import time
from datetime import datetime, timezone
from typing import Any, Sequence
from urllib.parse import urlsplit

import httpx
import jwt
from jwt import PyJWKClient

from .errors import HeimdallError, HeimdallForbiddenError, HeimdallUnauthorizedError
from .models import AuthContext, PolicyCheckResult, ProtectedResourceMetadata

DEFAULT_SCOPES_SUPPORTED: tuple[str, ...] = (
    "openid",
    "profile",
    "email",
    "urn:zitadel:iam:org:project:id:zitadel:aud",
)

ZITADEL_ORG_ID_CLAIM = "urn:zitadel:iam:org:id"
ZITADEL_PROJECT_ROLES_CLAIM = "urn:zitadel:iam:org:project:roles"

TOKEN_EXCHANGE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:token-exchange"
ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token"


def _strip_bearer(token: str) -> str:
    value = token.strip()
    if value.lower().startswith("bearer "):
        return value[7:].strip()
    return value


def _dedupe_preserve_order(items: Sequence[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            result.append(item)
    return result


def _parse_iso_timestamp(value: str | None) -> float | None:
    if not value:
        return None
    try:
        normalized = value.replace("Z", "+00:00")
        dt = datetime.fromisoformat(normalized)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except ValueError:
        return None


class _TTLCache:
    """Cache leve em memória com expiração por TTL (monotonic)."""

    def __init__(self) -> None:
        self._store: dict[str, tuple[float, Any]] = {}

    def get(self, key: str) -> Any | None:
        entry = self._store.get(key)
        if entry is None:
            return None
        expires_at, value = entry
        if time.monotonic() >= expires_at:
            self._store.pop(key, None)
            return None
        return value

    def set(self, key: str, value: Any, ttl_seconds: float) -> None:
        if ttl_seconds <= 0:
            self._store.pop(key, None)
            return
        self._store[key] = (time.monotonic() + ttl_seconds, value)

    def clear(self) -> None:
        self._store.clear()


class HeimdallClient:
    """Cliente assíncrono oficial do Heimdall (IAM & AuthZ MCP-First)."""

    def __init__(
        self,
        *,
        module_id: str,
        issuer_url: str,
        heimdall_api_url: str,
        resource_url: str | None = None,
        audience: str | list[str] | None = None,
        client_id: str | None = None,
        client_secret: str | None = None,
        m2m_token: str | None = None,
        jwks_uri: str | None = None,
        token_endpoint: str | None = None,
        jwt_algorithms: Sequence[str] = ("RS256", "RS384", "RS512", "ES256", "ES384", "EdDSA"),
        pat_cache_ttl_seconds: float = 15.0,
        authz_cache_ttl_seconds: float = 10.0,
        scopes_supported: Sequence[str] | None = None,
        jwks_client: PyJWKClient | None = None,
        http_client: httpx.AsyncClient | None = None,
        timeout: float = 10.0,
    ) -> None:
        self.module_id = module_id
        self.issuer_url = issuer_url.rstrip("/")
        self.heimdall_api_url = heimdall_api_url.rstrip("/")
        self.resource_url = (resource_url or f"https://{module_id}.auronforge.ai/mcp").rstrip("/")
        self.audience = audience
        self.client_id = client_id
        self.client_secret = client_secret
        self._static_m2m_token = m2m_token
        self.jwks_uri = (jwks_uri or f"{self.issuer_url}/oauth/v2/keys").rstrip("/")
        self.token_endpoint = (token_endpoint or f"{self.issuer_url}/oauth/v2/token").rstrip("/")
        self.jwt_algorithms = list(jwt_algorithms)
        self.pat_cache_ttl_seconds = pat_cache_ttl_seconds
        self.authz_cache_ttl_seconds = authz_cache_ttl_seconds
        self.scopes_supported = list(scopes_supported or DEFAULT_SCOPES_SUPPORTED)
        self.timeout = timeout

        self._jwks_client = jwks_client or PyJWKClient(self.jwks_uri)
        self._owns_http_client = http_client is None
        self._http_client = http_client or httpx.AsyncClient(timeout=timeout)

        self._pat_cache = _TTLCache()
        self._authz_cache = _TTLCache()
        self._m2m_cache = _TTLCache()

    async def __aenter__(self) -> HeimdallClient:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        """Fecha o cliente HTTP interno se gerenciado por esta instância."""
        if self._owns_http_client:
            await self._http_client.aclose()

    def clear_caches(self) -> None:
        """Limpa os caches locais de PAT, AuthZ e tokens M2M."""
        self._pat_cache.clear()
        self._authz_cache.clear()
        self._m2m_cache.clear()

    # ------------------------------------------------------------------
    # RFC 9728 — MCP OAuth 2.1 Protected Resource Metadata
    # ------------------------------------------------------------------

    def protected_resource_metadata(self) -> dict[str, Any]:
        """Retorna o documento RFC 9728 (`/.well-known/oauth-protected-resource`)."""
        metadata = ProtectedResourceMetadata(
            resource=self.resource_url,
            authorization_servers=[self.issuer_url],
            bearer_methods_supported=["header"],
            scopes_supported=list(self.scopes_supported),
        )
        return metadata.model_dump()

    def protected_resource_metadata_url(self) -> str:
        """Calcula a URL pública de descoberta `/.well-known/oauth-protected-resource`."""
        parsed = urlsplit(self.resource_url)
        if parsed.scheme and parsed.netloc:
            origin = f"{parsed.scheme}://{parsed.netloc}"
        else:
            origin = self.resource_url
        return f"{origin}/.well-known/oauth-protected-resource"

    def www_authenticate_header(
        self,
        *,
        error: str | None = None,
        error_description: str | None = None,
    ) -> str:
        """Gera o header `WWW-Authenticate` compatível com MCP OAuth 2.1 (RFC 9728)."""
        parts = [f'resource_metadata="{self.protected_resource_metadata_url()}"']
        if error:
            parts.append(f'error="{error}"')
        if error_description:
            safe_desc = error_description.replace('"', "'")
            parts.append(f'error_description="{safe_desc}"')
        return f"Bearer {', '.join(parts)}"

    # ------------------------------------------------------------------
    # Autenticação Unificada (JWT OIDC / Token Exchange / Scoped PAT)
    # ------------------------------------------------------------------

    async def verify_bearer(self, token: str) -> AuthContext:
        """Valida um Bearer token (PAT `hmd_*` via introspecção ou JWT via JWKS)."""
        raw_token = _strip_bearer(token)
        if not raw_token:
            raise HeimdallUnauthorizedError(
                "Missing bearer token",
                www_authenticate=self.www_authenticate_header(error="invalid_token"),
            )

        if raw_token.startswith("hmd_"):
            return await self._verify_pat(raw_token)
        return await self._verify_jwt(raw_token)

    async def _verify_pat(self, raw_token: str) -> AuthContext:
        cache_key = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        cached = self._pat_cache.get(cache_key)
        if cached is not None:
            return cached

        headers = await self._build_service_headers()
        url = f"{self.heimdall_api_url}/v1/pats/introspect"
        payload = {
            "token": raw_token,
            "target_module": self.module_id,
        }

        try:
            response = await self._http_client.post(url, json=payload, headers=headers)
        except httpx.HTTPError as exc:
            raise HeimdallError(
                f"Failed to introspect PAT against Heimdall API: {exc}",
                status_code=502,
                code="heimdall_api_error",
            ) from exc

        if response.status_code == 401:
            raise HeimdallUnauthorizedError(
                "PAT introspection rejected",
                www_authenticate=self.www_authenticate_header(error="invalid_token"),
            )
        if response.status_code >= 400:
            raise HeimdallError(
                f"Heimdall PAT introspection failed with status {response.status_code}",
                status_code=response.status_code,
                code="pat_introspect_failed",
            )

        data = response.json()
        if not data.get("active"):
            reason = data.get("reason") or "PAT is inactive, expired, or revoked"
            raise HeimdallUnauthorizedError(
                str(reason),
                www_authenticate=self.www_authenticate_header(
                    error="invalid_token",
                    error_description=str(reason),
                ),
            )

        roles = [str(r) for r in (data.get("roles") or [])]
        modules_from_claim = [str(m) for m in (data.get("modules") or [])]
        modules_from_roles = [r[len("module:") :] for r in roles if r.startswith("module:")]
        modules = _dedupe_preserve_order([*modules_from_claim, *modules_from_roles])

        ctx = AuthContext(
            auth_type="pat",
            user_id=str(data["user_id"]),
            org_id=str(data["org_id"]),
            modules=modules,
            roles=roles,
            scopes=[str(s) for s in (data.get("scopes") or [])],
            pat_id=str(data["pat_id"]) if data.get("pat_id") is not None else None,
            resource_filter=data.get("resource_filter"),
            raw_token=raw_token,
        )

        ttl = self.pat_cache_ttl_seconds
        exp_ts = _parse_iso_timestamp(data.get("expires_at"))
        if exp_ts is not None:
            remaining = exp_ts - time.time()
            if remaining <= 0:
                raise HeimdallUnauthorizedError(
                    "PAT has expired",
                    www_authenticate=self.www_authenticate_header(error="invalid_token"),
                )
            ttl = min(ttl, remaining)

        self._pat_cache.set(cache_key, ctx, ttl)
        return ctx

    async def _verify_jwt(self, raw_token: str) -> AuthContext:
        try:
            signing_key = await asyncio.to_thread(
                self._jwks_client.get_signing_key_from_jwt, raw_token
            )
            decode_options = {"verify_aud": self.audience is not None}
            payload: dict[str, Any] = jwt.decode(
                raw_token,
                signing_key.key,
                algorithms=self.jwt_algorithms,
                issuer=self.issuer_url,
                audience=self.audience,
                options=decode_options,
            )
        except jwt.ExpiredSignatureError as exc:
            raise HeimdallUnauthorizedError(
                "Token has expired",
                www_authenticate=self.www_authenticate_header(
                    error="invalid_token", error_description="The access token expired"
                ),
            ) from exc
        except jwt.InvalidTokenError as exc:
            raise HeimdallUnauthorizedError(
                f"Invalid JWT token: {exc}",
                www_authenticate=self.www_authenticate_header(
                    error="invalid_token", error_description="Invalid access token"
                ),
            ) from exc
        except Exception as exc:
            raise HeimdallUnauthorizedError(
                f"Unable to verify JWT signature: {exc}",
                www_authenticate=self.www_authenticate_header(error="invalid_token"),
            ) from exc

        user_id = payload.get("sub")
        if not user_id:
            raise HeimdallUnauthorizedError(
                "JWT is missing required 'sub' claim",
                www_authenticate=self.www_authenticate_header(error="invalid_token"),
            )

        org_id = payload.get(ZITADEL_ORG_ID_CLAIM) or payload.get("org_id")
        if not org_id:
            raise HeimdallUnauthorizedError(
                "JWT is missing required workspace claim (org_id)",
                www_authenticate=self.www_authenticate_header(error="invalid_token"),
            )

        roles = self._extract_roles(payload)
        modules = self._extract_modules(payload, roles)
        scopes = self._extract_scopes(payload)
        actor_module = self._extract_actor_module(payload)

        auth_type: str = "jwt"
        if payload.get("gty") == "client-credentials" or payload.get("auth_type") == "m2m":
            auth_type = "m2m"

        return AuthContext(
            auth_type=auth_type,  # type: ignore[arg-type]
            user_id=str(user_id),
            org_id=str(org_id),
            modules=modules,
            roles=roles,
            scopes=scopes,
            actor_module=actor_module,
            raw_token=raw_token,
        )

    @staticmethod
    def _extract_roles(payload: dict[str, Any]) -> list[str]:
        collected: list[str] = []
        zitadel_roles = payload.get(ZITADEL_PROJECT_ROLES_CLAIM)
        if isinstance(zitadel_roles, dict):
            collected.extend(str(k) for k in zitadel_roles.keys())
        elif isinstance(zitadel_roles, list):
            collected.extend(str(r) for r in zitadel_roles)

        raw_roles = payload.get("roles")
        if isinstance(raw_roles, list):
            collected.extend(str(r) for r in raw_roles)
        elif isinstance(raw_roles, dict):
            collected.extend(str(k) for k in raw_roles.keys())

        return _dedupe_preserve_order(collected)

    @staticmethod
    def _extract_modules(payload: dict[str, Any], roles: list[str]) -> list[str]:
        from_roles = [r[len("module:") :] for r in roles if r.startswith("module:")]
        raw_modules = payload.get("modules")
        from_claim = [str(m) for m in raw_modules] if isinstance(raw_modules, list) else []
        return _dedupe_preserve_order([*from_roles, *from_claim])

    @staticmethod
    def _extract_scopes(payload: dict[str, Any]) -> list[str]:
        raw_scope = payload.get("scope") or payload.get("scp")
        if isinstance(raw_scope, str):
            return [s for s in raw_scope.split() if s]
        if isinstance(raw_scope, list):
            return [str(s) for s in raw_scope if s]
        return []

    @staticmethod
    def _extract_actor_module(payload: dict[str, Any]) -> str | None:
        act = payload.get("act")
        if isinstance(act, dict) and act.get("sub"):
            return str(act["sub"])
        if isinstance(act, str) and act:
            return act
        return None

    # ------------------------------------------------------------------
    # Camada 1 (Entitlement de Módulo) e Camada 2 (PDP por Recurso)
    # ------------------------------------------------------------------

    def assert_module(self, ctx: AuthContext, module_id: str | None = None) -> None:
        """Garante que o workspace do `AuthContext` possui entitlement para o módulo."""
        target = module_id or self.module_id
        if target in ctx.modules or f"module:{target}" in ctx.roles:
            return
        raise HeimdallForbiddenError(
            f"Workspace '{ctx.org_id}' does not have access to module '{target}'",
            details={"org_id": ctx.org_id, "module_id": target},
        )

    @staticmethod
    def _matches_resource_filter(
        ctx: AuthContext,
        *,
        module_id: str,
        resource_type: str,
        resource_id: str,
    ) -> bool:
        if not ctx.resource_filter:
            return True

        scoped_key = f"{module_id}:{resource_type}"
        allowed_ids: list[str] | None = None
        if scoped_key in ctx.resource_filter:
            allowed_ids = ctx.resource_filter[scoped_key]
        elif resource_type in ctx.resource_filter:
            allowed_ids = ctx.resource_filter[resource_type]

        if allowed_ids is None:
            return True

        return "*" in allowed_ids or resource_id in allowed_ids

    async def check_policy(
        self,
        ctx: AuthContext,
        resource_type: str,
        resource_id: str,
        action: str,
        module_id: str | None = None,
    ) -> PolicyCheckResult:
        """Avalia permissão de recurso (checa `resource_filter` do PAT antes do PDP)."""
        target_module = module_id or self.module_id

        if not self._matches_resource_filter(
            ctx,
            module_id=target_module,
            resource_type=resource_type,
            resource_id=resource_id,
        ):
            return PolicyCheckResult(
                allowed=False,
                decision="deny",
                matched_grant_id=None,
                ttl_seconds=0,
            )

        cache_key = (
            f"{ctx.org_id}:{ctx.user_id}:{target_module}:{resource_type}:{resource_id}:{action}"
        )
        cached = self._authz_cache.get(cache_key)
        if cached is not None:
            return cached

        headers = await self._build_service_headers()
        url = f"{self.heimdall_api_url}/v1/authz/check"
        body = {
            "org_id": ctx.org_id,
            "user_id": ctx.user_id,
            "module_id": target_module,
            "resource_type": resource_type,
            "resource_id": resource_id,
            "action": action,
        }

        try:
            response = await self._http_client.post(url, json=body, headers=headers)
        except httpx.HTTPError as exc:
            raise HeimdallError(
                f"Failed to check policy against Heimdall API: {exc}",
                status_code=502,
                code="heimdall_api_error",
            ) from exc

        if response.status_code >= 400:
            raise HeimdallError(
                f"Heimdall AuthZ check failed with status {response.status_code}",
                status_code=response.status_code,
                code="authz_check_failed",
            )

        result = PolicyCheckResult.model_validate(response.json())
        ttl = min(float(result.ttl_seconds), self.authz_cache_ttl_seconds)
        if ttl > 0:
            self._authz_cache.set(cache_key, result, ttl)
        return result

    async def can(
        self,
        ctx: AuthContext,
        resource_type: str,
        resource_id: str,
        action: str,
        module_id: str | None = None,
    ) -> bool:
        """Retorna `True` se o usuário tem permissão para `action` em `resource_type:resource_id`."""
        result = await self.check_policy(
            ctx,
            resource_type=resource_type,
            resource_id=resource_id,
            action=action,
            module_id=module_id,
        )
        return result.allowed

    async def assert_can(
        self,
        ctx: AuthContext,
        resource_type: str,
        resource_id: str,
        action: str,
        module_id: str | None = None,
    ) -> None:
        """Exige permissão para `action` no recurso, lançando `HeimdallForbiddenError` se negado."""
        allowed = await self.can(
            ctx,
            resource_type=resource_type,
            resource_id=resource_id,
            action=action,
            module_id=module_id,
        )
        if not allowed:
            target_module = module_id or self.module_id
            raise HeimdallForbiddenError(
                f"Permission denied: cannot '{action}' on '{target_module}:{resource_type}:{resource_id}'",
                details={
                    "org_id": ctx.org_id,
                    "user_id": ctx.user_id,
                    "module_id": target_module,
                    "resource_type": resource_type,
                    "resource_id": resource_id,
                    "action": action,
                },
            )

    # ------------------------------------------------------------------
    # M2M (`client_credentials`) e Token Exchange (RFC 8693)
    # ------------------------------------------------------------------

    async def get_m2m_token(self, scopes: Sequence[str] | None = None) -> str:
        """Obtém (com cache) um token M2M via `client_credentials`."""
        if self._static_m2m_token and not (self.client_id and self.client_secret):
            return self._static_m2m_token

        if not self.client_id or not self.client_secret:
            raise HeimdallError(
                "client_id and client_secret are required to obtain an M2M token",
                status_code=500,
                code="missing_m2m_credentials",
            )

        scope_str = " ".join(scopes) if scopes else ""
        cache_key = f"m2m:{self.client_id}:{scope_str}"
        cached = self._m2m_cache.get(cache_key)
        if cached is not None:
            return cached

        form: dict[str, str] = {
            "grant_type": "client_credentials",
            "client_id": self.client_id,
            "client_secret": self.client_secret,
        }
        if scope_str:
            form["scope"] = scope_str

        try:
            response = await self._http_client.post(
                self.token_endpoint,
                data=form,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
        except httpx.HTTPError as exc:
            raise HeimdallError(
                f"Failed to request M2M token: {exc}",
                status_code=502,
                code="m2m_token_error",
            ) from exc

        if response.status_code >= 400:
            raise HeimdallError(
                f"M2M token request failed with status {response.status_code}",
                status_code=response.status_code,
                code="m2m_token_failed",
            )

        data = response.json()
        access_token = data.get("access_token")
        if not access_token:
            raise HeimdallError(
                "Token endpoint response is missing 'access_token'",
                status_code=502,
                code="invalid_token_response",
            )

        expires_in = float(data.get("expires_in", 300))
        ttl = max(1.0, expires_in - 30.0)
        self._m2m_cache.set(cache_key, str(access_token), ttl)
        return str(access_token)

    async def exchange_token(
        self,
        subject_token: str,
        target_module: str,
        *,
        target_audience: str | None = None,
        scopes: Sequence[str] | None = None,
    ) -> str:
        """Executa RFC 8693 OAuth 2.0 Token Exchange para delegação entre módulos."""
        clean_subject = _strip_bearer(subject_token)
        if not clean_subject:
            raise HeimdallUnauthorizedError("subject_token is required for token exchange")

        form: dict[str, str] = {
            "grant_type": TOKEN_EXCHANGE_GRANT_TYPE,
            "subject_token": clean_subject,
            "subject_token_type": ACCESS_TOKEN_TYPE,
            "requested_token_type": ACCESS_TOKEN_TYPE,
            "audience": target_audience or target_module,
        }
        if scopes:
            form["scope"] = " ".join(scopes)
        if self.client_id:
            form["client_id"] = self.client_id
        if self.client_secret:
            form["client_secret"] = self.client_secret

        try:
            response = await self._http_client.post(
                self.token_endpoint,
                data=form,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
        except httpx.HTTPError as exc:
            raise HeimdallError(
                f"Failed to exchange token: {exc}",
                status_code=502,
                code="token_exchange_error",
            ) from exc

        if response.status_code == 401:
            raise HeimdallUnauthorizedError(
                "Token exchange unauthorized",
                www_authenticate=self.www_authenticate_header(error="invalid_token"),
            )
        if response.status_code >= 400:
            raise HeimdallError(
                f"Token exchange failed with status {response.status_code}",
                status_code=response.status_code,
                code="token_exchange_failed",
            )

        data = response.json()
        access_token = data.get("access_token")
        if not access_token:
            raise HeimdallError(
                "Token exchange response is missing 'access_token'",
                status_code=502,
                code="invalid_token_response",
            )
        return str(access_token)

    async def _build_service_headers(self) -> dict[str, str]:
        headers: dict[str, str] = {"Accept": "application/json"}
        if self._static_m2m_token:
            headers["Authorization"] = f"Bearer {_strip_bearer(self._static_m2m_token)}"
        elif self.client_id and self.client_secret:
            token = await self.get_m2m_token()
            headers["Authorization"] = f"Bearer {token}"
        return headers
