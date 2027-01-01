# Arquitetura do Heimdall — Identity & Authorization Provider (AuronForge)

Este documento consolida a arquitetura do **Heimdall**, o sistema centralizado de autenticação, identidade e autorização para os 5 módulos do Hub de IA da **AuronForge**, utilizando **Zitadel** (Apache 2.0) como motor OIDC/OAuth 2.0.

---

## 1. Visão Geral dos Componentes

O Heimdall é dividido em **3 blocos** com responsabilidades bem definidas para manter a solução escalável, segura e *plug and play*:

```mermaid
flowchart TD
    U["Usuário (Browser / App)"] -->|"1. Login SSO (OIDC + PKCE)"| Z["Heimdall Core (Zitadel)"]
    U -->|"2. Request com JWT (org_id ativo)"| M1["Módulo A (ex: Ultron - TS/Python)"]
    M1 -->|"3. Valida JWT offline via JWKS"| Z
    M1 -->|"4. Token Exchange (RFC 8693) ou M2M"| Z
    M1 <-->|"5. Chamada bidirecional em malha"| M2["Módulo B (ex: Minerva - TS/Python)"]
    M1 -->|"6. Checa permissão por recurso (Projeto X)"| A["Heimdall Control & AuthZ API"]
    M2 -->|"6. Checa permissão por recurso (Projeto X)"| A
    A -->|"Provisioning (Orgs, Grants, Convites)"| Z
    A --> DB[("PostgreSQL (Políticas por Recurso)")]
    Z --> ZDB[("PostgreSQL (Identidade & Auditoria)")]
```

### Papel de cada bloco
1. **Heimdall Core (`Zitadel`)**:
   - Motor criptográfico de identidade e protocolos: **OIDC**, **OAuth 2.0**, **PKCE**, **M2M (Client Credentials / JWT Profile)**, **Token Exchange (RFC 8693)**, **MFA**, **Enterprise SSO** (Google Workspace, Microsoft Entra ID, SAML) e **trilha de auditoria imutável**.
2. **Heimdall Control & AuthZ API** *(serviço fino da AuronForge)*:
   - **Camada 2 de Autorização (PDP):** responde em milissegundos se um usuário/serviço pode executar uma ação em um recurso específico (ex.: *"pode publicar no Projeto X da Minerva dentro da Empresa A?"*). No MVP usa tabelas relacionais limpas no Postgres; se a árvore de permissões crescer muito, pode plugar **OpenFGA** (Apache 2.0) por baixo sem quebrar nenhum módulo.
   - **Onboarding & Gestão de Workspaces:** automatiza via Zitadel Management API a criação do Workspace Pessoal de novos usuários, onboarding de empresas parceiras, ativação/desativação de módulos contratados e convites.
3. **Heimdall SDK (`@auronforge/heimdall` em TS e `auronforge-heimdall` em Python)**:
   - Camada *plug and play* instalada nos 5 módulos. Encapsula validação JWKS local, leitura de `org_id`/módulos/papéis, chamada ao `/v1/authz/check` e helper para fazer *Token Exchange* ao chamar outro módulo.

---

## 2. Modelo Multi-Tenant Híbrido (Pessoal vs. Empresas)

Para garantir que um usuário possa pertencer à **Empresa A** e também usar a plataforma de forma **individual** sem jamais misturar acessos, dados ou permissões:

- **1 Identidade Única (`sub`):** a pessoa tem um único login/senha (ou login social/SSO) no Heimdall.
- **Todo acesso acontece dentro de 1 Workspace (`Organization` no Zitadel):**
  - **Workspace Pessoal:** criado automaticamente para cada usuário (`personal_<user_id>`), contendo apenas os módulos que ele adquiriu individualmente.
  - **Workspaces Empresariais:** uma Organization por cliente/parceiro (ex.: `AuronForge`, `Empresa A`, `Parceiro B`), contendo apenas os módulos contratados por aquela empresa.
- **Isolamento Estrito no Token:**
  - Todo token emitido pelo Heimdall é escopado para **exatamente 1 `org_id`** (via scope `urn:zitadel:iam:org:id:{org_id}`).
  - Quando o usuário troca o seletor de workspace na interface (de *Pessoal* para *Empresa A*), o app solicita um novo token para o `org_id` da Empresa A — sem precisar digitar senha novamente, mas com um conjunto completamente separado de módulos, papéis e dados.

> [!IMPORTANT]
> **Regra de ouro para os 5 módulos:** toda tabela de dados nos 5 módulos (projetos, artefatos, agentes, memórias, etc.) deve carregar `org_id` (tenant) e filtrar todas as queries usando o `org_id` extraído do JWT validado — nunca de um header ou body enviado livremente pelo cliente.

---

## 3. Autorização em 2 Camadas ("Poderes")

Para suportar tanto o bloqueio por módulo não contratado quanto regras granulares como *"só pode publicar no Projeto X da Minerva"*, a autorização é dividida em duas camadas complementares:

### Camada 1 — No Token JWT (Stateless, ~0ms via cache JWKS)
Controla **Identidade**, **Workspace Ativo**, **Módulos Contratados** e **Papéis Base**.

No Zitadel, modelamos um **Project** principal (`AuronForge Hub`) com papéis estruturados por módulo e concedemos **Project Grants** específicos para cada Organização (definindo exatamente quais módulos aquela Org contratou):

| Tipo de Poder | Exemplo de Role / Claim no JWT | O que controla |
| :--- | :--- | :--- |
| **Acesso ao Módulo (Entitlement)** | `module:ultron`, `module:minerva` | Bloqueia na porta se o workspace não contratou o módulo. |
| **Papel na Organização** | `org:owner`, `org:admin`, `org:member` | Gestão do workspace, convites e configurações gerais. |
| **Papel no Módulo** | `minerva:editor`, `minerva:viewer`, `ultron:operator` | Capacidades gerais dentro daquele módulo. |

Exemplo simplificado das claims do JWT:
```json
{
  "sub": "user_294810",
  "urn:zitadel:iam:org:id": "org_empresa_a",
  "urn:zitadel:iam:org:project:roles": {
    "module:ultron": { "org_empresa_a": "Empresa A" },
    "module:minerva": { "org_empresa_a": "Empresa A" },
    "minerva:editor": { "org_empresa_a": "Empresa A" }
  },
  "act": {
    "sub": "svc_ultron"
  }
}
```
*(O campo `act` aparece apenas quando um módulo está agindo em nome do usuário via Token Exchange.)*

### Camada 2 — Por Recurso Específico (Stateful via Heimdall AuthZ API)
Controla **permissões finas por recurso** (ex.: Projeto X na Minerva, Agente Y no Ultron) sem inflar o JWT e com revogação imediata:

```http
POST /v1/authz/check
Authorization: Bearer <token_m2m_do_modulo>

{
  "user_id": "user_294810",
  "org_id": "org_empresa_a",
  "module": "minerva",
  "resource_type": "project",
  "resource_id": "proj_x",
  "action": "publish"
}
```
Resposta:
```json
{
  "allowed": true,
  "reason": "explicit_project_grant"
}
```

---

## 4. Comunicação Bidirecional em Malha entre os 5 Módulos

Qualquer módulo (**A, B, C, D ou E**) pode chamar qualquer outro módulo em dois modos padronizados:

### Modo 1 — Sistema para Sistema (M2M puro, sem usuário humano)
Usado para rotinas de background, indexação, webhooks internos ou jobs.
- Cada módulo possui uma **Service Account** no Zitadel autenticada via **JWT Profile** (chave privada assimétrica, sem segredo estático frágil).
- O módulo obtém um access token com escopo da API destino e faz a chamada.

### Modo 2 — Em Nome do Usuário (Delegação / RFC 8693 Token Exchange)
Usado quando um usuário dispara uma ação no **Módulo A** que precisa ler ou gravar no **Módulo B** respeitando exatamente o workspace e os poderes daquele usuário (ex.: Ultron salvando artefato na Minerva, ou Minerva consultando contexto no Ultron).

```mermaid
sequenceDiagram
    participant U as Usuário (Empresa A)
    participant A as Módulo A (ex: Ultron)
    participant Z as Heimdall Core (Zitadel)
    participant B as Módulo B (ex: Minerva)
    participant P as Heimdall AuthZ API

    U->>A: Ação (Bearer JWT_A: sub=UserX, org=EmpresaA)
    A->>A: Valida JWT_A via JWKS + checa module:ultron
    A->>Z: POST /oauth/v2/token (Token Exchange: subject_token=JWT_A, audience=minerva)
    Z-->>A: JWT_B (sub=UserX, org=EmpresaA, act=svc_ultron, roles=EmpresaA)
    A->>B: POST /artifacts (Bearer JWT_B)
    B->>B: Valida JWT_B via JWKS + checa module:minerva
    B->>P: POST /v1/authz/check (UserX, EmpresaA, project:X, publish)
    P-->>B: { allowed: true }
    B-->>A: 201 Created (Artefato salvo na Empresa A)
    A-->>U: Resposta final
```

**Por que isso resolve a segurança de ponta a ponta:**
- Se o usuário estiver no **Workspace Pessoal** e não tiver contratado a Minerva, o `JWT_B` não terá `module:minerva` e a Minerva rejeita automaticamente.
- Se o usuário tiver acesso à Minerva na **Empresa A**, mas não puder publicar no **Projeto X**, a Camada 2 bloqueia.
- Na auditoria da Minerva, fica registrado: *"Usuário X publicou no Projeto X (Empresa A) **via Ultron**"*.

---

## 5. Experiência "Plug & Play" (TypeScript e Python)

Para que os 5 módulos não precisem reimplementar lógica de OAuth2/JWKS/AuthZ, criamos dois pacotes internos finos (`@auronforge/heimdall` e `auronforge-heimdall`) que expõem a mesma interface idiomática:

### Exemplo em Python (FastAPI)
```python
from auronforge_heimdall import Heimdall, require_module, require_resource

heimdall = Heimdall(issuer="https://auth.auronforge.ai", module_id="minerva")

@app.post("/projects/{project_id}/artifacts")
async def publish_artifact(
    project_id: str,
    ctx = Depends(require_module("minerva")),
):
    await heimdall.assert_can(ctx, resource_type="project", resource_id=project_id, action="publish")
    # ctx.user_id, ctx.org_id e ctx.actor_module já garantidos!
```

### Exemplo em TypeScript (Express / Fastify / Next.js)
```ts
import { HeimdallClient } from "@auronforge/heimdall";

const heimdall = new HeimdallClient({
  issuer: "https://auth.auronforge.ai",
  moduleId: "ultron",
});

// Chamando a Minerva em nome do usuário atual (bidirecional para qualquer módulo):
const delegatedToken = await heimdall.exchangeToken(req.auth.rawToken, {
  targetModule: "minerva",
});
```

---

## 6. Roadmap Sugerido de Implementação

| Fase | Escopo | Entregável |
| :--- | :--- | :--- |
| **Fase 1 — Fundação** | Subir Zitadel + Postgres via Docker Compose, configurar domínio/branding **Heimdall**, modelar Project `AuronForge Hub` com os 5 módulos e criar Org `AuronForge`. | Heimdall Core rodando com SSO e emissão de tokens escopados por `org_id`. |
| **Fase 2 — AuthZ & SDKs** | Construir o serviço fino **Heimdall Control & AuthZ API** (permissões por recurso + onboarding de orgs/workspace pessoal) e os SDKs TS + Python. | Contratos *plug and play* prontos para plugar nos módulos. |
| **Fase 3 — Piloto Bidirecional** | Integrar os 2 primeiros módulos que já se comunicam (ex.: Ultron ↔ Minerva), validando SSO, bloqueio por módulo não contratado, permissão por projeto e Token Exchange bidirecional. | Fluxo ponta a ponta validado em produção interna. |
| **Fase 4 — Rollout & MVP Parceiro** | Plugar os outros 3 módulos, adicionar seletor de Workspace (Pessoal ↔ Empresa) no Hub e habilitar fluxo de convite + SSO corporativo para o primeiro parceiro. | Plataforma pronta para rodar MVP dentro de um parceiro B2B. |
