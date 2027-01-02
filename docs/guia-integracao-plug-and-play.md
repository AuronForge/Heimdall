# Guia "Plug and Play" — Como Plugar o Heimdall na Sua Aplicação

> **Para quem é este guia:** qualquer pessoa desenvolvedora (mesmo sem experiência prévia com OAuth 2.0, OIDC ou Zitadel) que precisa proteger uma aplicação **TypeScript/Node.js** ou **Python** (Web, API ou servidor MCP) usando o **Heimdall by AuronForge**.

---

## 1. Em 30 segundos: o que o Heimdall faz por você?

Ao plugar o Heimdall, a sua aplicação **não precisa**:
- Criar telas de login, cadastro ou recuperação de senha;
- Armazenar senhas ou gerenciar chaves de API manualmente;
- Misturar dados entre a conta pessoal e a empresa de um usuário;
- Criar lógica própria para saber quem pagou pelo seu módulo ou quem pode editar qual projeto.

Você só instala **1 SDK**, configura **3 variáveis de ambiente** e recebe em toda requisição um objeto pronto (`ctx` / `AuthContext`) dizendo:
- **`userId`**: quem é a pessoa;
- **`orgId`**: em qual **Workspace** ela está agora (Pessoal ou Empresa — use SEMPRE para filtrar dados no seu banco!);
- **`modules`**: quais módulos aquele workspace contratou;
- **`actorModule`**: se a chamada veio de outro módulo agindo em nome do usuário (ex.: `sa-ultron`).

---

## 2. Glossário Rápido (sem jargão)

| Termo | O que significa na prática |
| :--- | :--- |
| **`org_id` (Workspace)** | A "casa" onde o usuário está operando agora (ex.: *Workspace Pessoal* ou *Empresa A*). Nunca misture dados entre `org_id` diferentes. |
| **Camada 1 (`module:<nome>`)** | Porta de entrada: verifica se o workspace contratou o seu módulo (ex.: `module:minerva`). Validada offline em `< 2ms`. |
| **Camada 2 (`assertCan`)** | Permissão fina por item específico (ex.: *"usuário X pode `publish` no `project:proj_x`?"*). Revogação instantânea. |
| **Scoped PAT (`hmd_live_*`)** | Token pessoal criado no Portal Heimdall para clientes **MCP locais**, scripts ou testes via `curl` (sem precisar de browser). Já nasce travado em 1 `org_id` e nos módulos escolhidos. |
| **Token Exchange** | Quando o Módulo A (ex.: Ultron) chama o Módulo B (ex.: Minerva) **em nome do usuário**, preservando quem é o usuário e qual empresa ele está usando. |

---

## 3. Passo 1 — Configure as Variáveis de Ambiente (`.env`)

Adicione estas variáveis no `.env` da sua aplicação:

```env
# Obrigatórias
HEIMDALL_ENABLED=true
HEIMDALL_ISSUER_URL=http://localhost:8080
HEIMDALL_API_URL=http://localhost:8080
HEIMDALL_MODULE_ID=minerva   # troque pelo ID do seu módulo (ultron, minerva, jarvis, pandora, alexandria)

# Opcionais (necessárias apenas se seu módulo chamar outros módulos via Token Exchange ou consultar Camada 2 via M2M)
HEIMDALL_CLIENT_ID=sa-minerva
HEIMDALL_CLIENT_SECRET=<pegar_com_time_auronforge>
```

*(Em produção, troque `http://localhost:8080` por `https://auth.auronforge.ai`.)*

---

## 4. Passo 2 — Instale o SDK da sua linguagem

### Se a sua aplicação é **TypeScript / Node.js / Fastify / Next.js**
```bash
# Instalação local no workspace AuronForge:
npm install file:../heimdall/heimdall-sdk-ts

# (Ou via registry interno quando publicado:)
# npm install @auronforge/heimdall
```

### Se a sua aplicação é **Python / FastAPI / FastMCP**
```bash
# Instalação local no workspace AuronForge:
pip install -e ../heimdall/heimdall-sdk-python

# Com suporte pronto a FastAPI:
pip install -e "../heimdall/heimdall-sdk-python[fastapi]"
```

---

## 5. Passo 3 — Copie e Cole no Seu Framework

### Opção A — TypeScript com **Fastify** (API ou MCP)

```ts
import Fastify from 'fastify';
import { HeimdallClient } from '@auronforge/heimdall';
import {
  createRequireModuleHook,
  registerMcpProtectedResourceRoute,
} from '@auronforge/heimdall/fastify';

const heimdall = new HeimdallClient({
  issuerUrl: process.env.HEIMDALL_ISSUER_URL!,
  heimdallApiUrl: process.env.HEIMDALL_API_URL,
  moduleId: process.env.HEIMDALL_MODULE_ID!, // ex: "minerva"
  resourceUrl: 'http://localhost:3000/api/mcp',
  clientId: process.env.HEIMDALL_CLIENT_ID,
  clientSecret: process.env.HEIMDALL_CLIENT_SECRET,
});

const app = Fastify();

// 1. Expõe automaticamente /.well-known/oauth-protected-resource (padrão MCP OAuth 2.1)
registerMcpProtectedResourceRoute(app, heimdall);

// 2. Protege sua rota (aceita JWT do browser, OAuth 2.1 MCP e Scoped PAT hmd_live_*)
app.post(
  '/projects/:projectId/publish',
  { preHandler: createRequireModuleHook(heimdall) },
  async (req) => {
    const ctx = req.heimdallAuth!; // userId, orgId, modules, roles já validados!
    const { projectId } = req.params as { projectId: string };

    // 3. (Opcional) Camada 2 — verifica permissão específica no Projeto
    await heimdall.assertCan(ctx, {
      resourceType: 'project',
      resourceId: projectId,
      action: 'publish',
    });

    // 4. Salve/consulte sempre filtrando por ctx.orgId!
    return { ok: true, publishedBy: ctx.userId, workspace: ctx.orgId };
  }
);
```

### Opção B — Python com **FastAPI** (API ou MCP)

```python
import os
from fastapi import Depends, FastAPI
from auronforge_heimdall import AuthContext, HeimdallClient
from auronforge_heimdall.fastapi import register_mcp_metadata_route, require_module

heimdall = HeimdallClient(
    issuer_url=os.environ["HEIMDALL_ISSUER_URL"],
    heimdall_api_url=os.getenv("HEIMDALL_API_URL"),
    module_id=os.environ["HEIMDALL_MODULE_ID"],  # ex: "jarvis"
    resource_url="http://localhost:8765/mcp",
    client_id=os.getenv("HEIMDALL_CLIENT_ID"),
    client_secret=os.getenv("HEIMDALL_CLIENT_SECRET"),
)

app = FastAPI()

# 1. Expõe /.well-known/oauth-protected-resource (padrão MCP OAuth 2.1)
register_mcp_metadata_route(app, heimdall)

# 2. Protege sua rota com 1 linha
@app.post("/projects/{project_id}/publish")
async def publish_project(
    project_id: str,
    ctx: AuthContext = Depends(require_module(heimdall)),
):
    # 3. (Opcional) Camada 2 — verifica permissão específica no Projeto
    await heimdall.assert_can(
        ctx,
        resource_type="project",
        resource_id=project_id,
        action="publish",
    )

    return {"ok": True, "user_id": ctx.user_id, "org_id": ctx.org_id}
```

### Opção C — Chamar Outro Módulo em Nome do Usuário (Malha Bidirecional)

Quando o seu módulo (ex.: **Ultron**) precisa chamar outro módulo (ex.: **Minerva**) respeitando as permissões e a empresa do usuário atual:

```ts
// TypeScript
const delegatedToken = await heimdall.exchangeToken(ctx.rawToken, {
  targetModule: 'minerva',
});

await fetch('http://localhost:3000/api/artifacts', {
  method: 'POST',
  headers: { Authorization: `Bearer ${delegatedToken}` },
  body: JSON.stringify({ title: 'Relatório' }),
});
```

```python
# Python
delegated_token = await heimdall.exchange_token(ctx.raw_token, target_module="minerva")
```

---

## 6. Como Testar Sua Integração em 2 Minutos (sem Frontend)

1. Abra o **Portal Heimdall** em `http://localhost:4306` → aba **Scoped PATs (MCP)**.
2. Selecione o Workspace desejado no topo e gere um token `hmd_live_...` habilitando o seu módulo.
3. Teste 3 chamadas com `curl`:

```bash
# 1) Sem token -> deve retornar 401 + header WWW-Authenticate
curl -i http://localhost:SEU_PORT/sua-rota-protegida

# 2) Descoberta MCP OAuth 2.1 -> deve retornar 200 JSON com authorization_servers
curl http://localhost:SEU_PORT/.well-known/oauth-protected-resource

# 3) Com seu Scoped PAT -> deve retornar 200 OK com seu userId e orgId
curl -H "Authorization: Bearer hmd_live_SEU_TOKEN" http://localhost:SEU_PORT/sua-rota-protegida
```

---

## 7. Erros Comuns e Como Resolver

| HTTP | Código | O que aconteceu | Como resolver |
| :---: | :--- | :--- | :--- |
| `401` | `unauthorized` | Token ausente, expirado ou PAT revogado. | Faça login novamente ou gere um novo PAT no Portal Heimdall (`:4306`). |
| `403` | `module_not_entitled` | O workspace atual não contratou o seu módulo (ou o usuário não tem assento atribuído). | Verifique na aba **Módulos** e **Assentos & Equipe** do Portal Heimdall. |
| `403` | `resource_forbidden` | O usuário tem acesso ao módulo, mas não tem permissão naquele Projeto/Recurso específico. | Conceda acesso na aba **Permissões por Recurso** (`POST /v1/authz/grants`). |
| `403` | `seat_limit_reached` | A empresa atingiu o limite de assentos pagos (`max_seats`) naquele módulo. | Libere um assento inativo ou abra uma solicitação de upgrade em **Solicitações de Acesso**. |
| `429` | `rate_limit_exceeded` | Muitas requisições em curto espaço de tempo. | Aguarde alguns segundos ou aumente `RATE_LIMIT_MAX` na `heimdall-api`. |

---

## 8. Exemplos Reais Já Plugados no Hub AuronForge

Se quiser consultar código real em funcionamento no workspace:
- **Next.js (TypeScript):** `minerva/apps/web/src/lib/heimdall.ts`
- **Node HTTP (TypeScript):** `ultron/apps/dashboard/src/heimdall.ts`
- **FastAPI (Python):** `jarvis/engine/src/productforge_engine/security/heimdall.py`
- **HTTP Server (Python):** `alexandria/services/alexandria-core/src/alexandria_core/security/heimdall.py`
