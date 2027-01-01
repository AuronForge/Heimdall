# `auronforge-heimdall` (Heimdall SDK Python)

SDK Python oficial do **Heimdall** (AuronForge IAM & AuthZ **MCP-First**).

Fornece autenticação unificada (`AuthContext`) para **JWT OIDC (Zitadel)**, **Token Exchange (RFC 8693)** e **Scoped PATs (`hmd_live_*`)**, verificação de entitlement por módulo (Camada 1), checagem de permissões por recurso no PDP (Camada 2) e descoberta OAuth 2.1 **RFC 9728** para clientes MCP.

## Instalação

```bash
pip install auronforge-heimdall
```

Com suporte a **FastAPI**:

```bash
pip install "auronforge-heimdall[fastapi]"
```

Para desenvolvimento e testes locais:

```bash
pip install -e ".[dev]"
pytest
```

## Uso com FastAPI

```python
from fastapi import Depends, FastAPI
from auronforge_heimdall import AuthContext, HeimdallClient
from auronforge_heimdall.fastapi import register_mcp_metadata_route, require_module

app = FastAPI(title="Minerva API")

heimdall = HeimdallClient(
    module_id="minerva",
    issuer_url="https://auth.auronforge.ai",
    heimdall_api_url="https://auth.auronforge.ai",
    resource_url="https://minerva.auronforge.ai/mcp",
    client_id="svc_minerva",
    client_secret="***",
)

# Expõe GET /.well-known/oauth-protected-resource (RFC 9728)
register_mcp_metadata_route(app, heimdall)


@app.post("/v1/projects/{project_id}/publish")
async def publish_artifact(
    project_id: str,
    ctx: AuthContext = Depends(require_module(heimdall)),
):
    # Camada 2: valida resource_filter (se PAT) + PDP /v1/authz/check
    await heimdall.assert_can(ctx, "project", project_id, "publish")
    return {"status": "published", "org_id": ctx.org_id, "user_id": ctx.user_id}
```

## Uso com FastMCP / Starlette

```python
from starlette.requests import Request
from starlette.responses import JSONResponse
from auronforge_heimdall import (
    HeimdallClient,
    HeimdallForbiddenError,
    HeimdallMCPAuth,
    HeimdallUnauthorizedError,
)

heimdall = HeimdallClient(
    module_id="ultron",
    issuer_url="https://auth.auronforge.ai",
    heimdall_api_url="https://auth.auronforge.ai",
    resource_url="https://ultron.auronforge.ai/mcp",
    client_id="svc_ultron",
    client_secret="***",
)
mcp_auth = HeimdallMCPAuth(heimdall)


async def mcp_endpoint(request: Request):
    try:
        ctx = await mcp_auth.authenticate_request(request)
    except HeimdallUnauthorizedError as err:
        return JSONResponse(
            {"error": err.message},
            status_code=401,
            headers=mcp_auth.unauthorized_headers(),
        )
    except HeimdallForbiddenError as err:
        return JSONResponse({"error": err.message}, status_code=403)

    # Delegação segura para outro módulo via RFC 8693 Token Exchange
    minerva_token = await heimdall.exchange_token(
        subject_token=ctx.raw_token,
        target_module="minerva",
        target_audience="https://minerva.auronforge.ai/mcp",
        scopes=["minerva:publish"],
    )
    return JSONResponse({"org_id": ctx.org_id, "delegated": bool(minerva_token)})
```

## Contratos Suportados

- **Autenticação Unificada (`verify_bearer`)**:
  - Tokens iniciados com `hmd_` -> `POST /v1/pats/introspect` com cache TTL curto em memória.
  - JWTs OIDC -> validação via JWKS (`{issuer_url}/oauth/v2/keys`) com `PyJWT` (`PyJWKClient`), extraindo `sub`, `urn:zitadel:iam:org:id` (fallback `org_id`), `urn:zitadel:iam:org:project:roles`, `act.sub` e `modules` (`module:*`).
- **Camada 1 (`assert_module`)**: exige entitlement do módulo no workspace ativo (`403 Forbidden`).
- **Camada 2 (`can` / `assert_can`)**: avalia `ctx.resource_filter` (restrição local de PAT) antes de consultar `POST /v1/authz/check`.
- **M2M & Delegação**: `get_m2m_token` (`client_credentials` com cache) e `exchange_token` (**RFC 8693**).
- **MCP OAuth 2.1 Discovery**: `protected_resource_metadata` (**RFC 9728**) e `www_authenticate_header`.
