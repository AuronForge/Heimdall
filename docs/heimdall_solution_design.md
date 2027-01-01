# Desenho de Solução — Heimdall (AuronForge)

> [!NOTE]
> Este documento define **o que** o Heimdall resolve, **quais são os limites de responsabilidade** entre ele e os 5 módulos do Hub (MCP-First), e **todas as jornadas de acesso**. O desenho técnico interno (estilo arquitetural, Hexagonal, módulos e deploy) está no documento complementar `heimdall_architecture_design.md`.

---

## 1. Visão e Fronteira de Responsabilidades

O **Heimdall** é o ponto único de verdade da AuronForge para **Identidade (quem é)**, **Contexto (em qual workspace está)**, **Licenciamento de Módulos (o que contratou)** e **Poderes/Autorização (o que pode fazer e em qual recurso)**.

### O que É responsabilidade do Heimdall vs. o que FICA nos 5 Módulos

| Domínio | Responsabilidade do **Heimdall** | Responsabilidade de **Cada Módulo (Ultron, Minerva, etc.)** |
| :--- | :--- | :--- |
| **Identidade & Login** | Cadastro, login SSO, MFA, recuperação de conta, SSO corporativo de parceiros (Google/Entra ID/SAML). | **Zero.** Apenas confia nos tokens emitidos/validados pelo Heimdall. |
| **Workspaces (Tenancy)** | Criar e gerenciar Workspace Pessoal e Workspaces Empresariais; convites; troca de contexto isolada. | **Isolamento de dados:** persistir `org_id` em suas tabelas e filtrar toda query pelo `org_id` do token. |
| **Acesso a Módulos (Entitlements)** | Definir quais dos 5 módulos cada Workspace contratou/habilitou. | **Enforcement na porta:** usar o middleware do SDK para rejeitar requisições sem o módulo habilitado. |
| **Permissões por Recurso** | Armazenar e responder decisões de política (*"User X pode `publish` no `project:Y` na `Empresa A`?"*). | **Informar o recurso alvo:** chamar `heimdall.assertCan(...)` passando o ID do projeto/recurso que está sendo acessado. |
| **MCP-First Auth** | Prover OAuth 2.1 (PKCE/DCR) para clientes MCP remotos + emissão/revogação de **Scoped PATs** para MCP local/CLI. | Expor o metadado `/.well-known/oauth-protected-resource` (via SDK) e validar Bearer (JWT ou PAT) em cada tool call MCP. |
| **Malha Bidirecional** | Autenticar serviços (M2M) e emitir tokens delegados (Token Exchange) preservando `sub`, `org_id` e `act`. | Solicitar token M2M ou Token Exchange via SDK ao chamar outro módulo. |
| **Regras de Negócio** | **Zero.** Não conhece a estrutura interna de artefatos, embeddings, prompts ou pipelines de IA. | **Total.** Toda lógica de domínio do módulo permanece no próprio módulo. |

---

## 2. Atores e Jornadas de Acesso (MCP-First + Web + Malha)

```mermaid
flowchart LR
    subgraph Atores["Atores & Clientes"]
        H["Usuário Humano (Web / Hub UI)"]
        MR["Cliente MCP Remoto (IDE / Agente OAuth 2.1)"]
        ML["Cliente MCP Local / CLI (Scoped PAT)"]
        MOD["Módulos do Hub (Ultron, Minerva, etc.)"]
    end

    subgraph Heimdall["Heimdall (Control Plane de Auth & AuthZ)"]
        CORE["Identidade & Tokens (Zitadel)"]
        CTRL["Control Plane, PATs & AuthZ PDP (Heimdall API)"]
    end

    H -->|"OIDC + PKCE"| CORE
    MR -->|"OAuth 2.1 + PKCE + Resource Indicator"| CORE
    ML -->|"Scoped API Key / PAT (1 org_id)"| CTRL
    MOD <-->|"M2M + RFC 8693 Token Exchange"| CORE
    MOD -->|"Check de Recurso (Projeto X)"| CTRL
```

### Jornada 1 — Usuário Híbrido (Workspace Pessoal vs. Empresa A)
1. O usuário autentica uma única vez no Heimdall.
2. Ele possui seu **Workspace Pessoal** (`org_personal_X`) e pode ser membro de N **Workspaces Empresariais** (`org_empresa_a`, `org_auronforge`).
3. Todo token emitido é estritamente amarrado a **1 único `org_id`**.
4. Ao alternar de *Pessoal* para *Empresa A*, o frontend troca o token para o novo `org_id`. Módulos contratados, papéis, projetos e dados nunca se cruzam.

### Jornada 2 — Bloqueio por Módulo Não Contratado
1. O usuário tem acesso ao **Ultron** no Workspace Pessoal, mas não adquiriu a **Minerva**.
2. O token emitido para o Workspace Pessoal contém `module:ultron`, mas **não** contém `module:minerva`.
3. Se ele (ou o Ultron em nome dele) tentar acessar a Minerva nesse workspace, o middleware do SDK na Minerva barra imediatamente (`403 Forbidden — module_not_entitled`).

### Jornada 3 — Permissão Fina por Recurso (ex.: Publicar apenas no Projeto X)
1. Na **Empresa A**, o usuário tem acesso ao Ultron e à Minerva (`module:minerva`).
2. Ele tenta publicar um artefato no `Projeto X` (permitido) e depois no `Projeto Z` (não permitido).
3. A Minerva valida o JWT localmente (Camada 1) e consulta a API do Heimdall (Camada 2): `can(user, org=EmpresaA, resource=minerva:project:Z, action=publish)`.
4. O Heimdall responde `allowed: false` e a ação é bloqueada imediatamente.

### Jornada 4 — Cliente MCP Remoto (Padrão MCP OAuth 2.1)
1. Um cliente MCP (ex.: IDE ou agente conectado via Streamable HTTP) tenta chamar uma tool na **Minerva MCP** sem token.
2. A Minerva MCP (via SDK Python do Heimdall) responde `401 Unauthorized` com o header `WWW-Authenticate` apontando para `/.well-known/oauth-protected-resource`.
3. O cliente MCP descobre o Heimdall como Authorization Server, executa **OAuth 2.1 + PKCE** (escolhendo o Workspace ativo na tela do Heimdall) e recebe um JWT com `aud: minerva` e `org_id`.
4. Toda chamada de tool MCP passa a carregar o JWT; a Minerva valida a Camada 1 + Camada 2 antes de executar a tool.

### Jornada 5 — Cliente MCP Local / CLI / Headless (Scoped PAT)
1. Para cenários onde não há fluxo interativo de browser (MCP via `stdio` local, scripts, CLIs, automações), o usuário acessa o portal/CLI do Heimdall dentro de um **Workspace específico** (ex.: *Empresa A*) e gera um **Scoped PAT** (ex.: `hmd_live_...`).
2. Esse PAT nasce com:
   - `org_id` fixo (nunca mistura Pessoal e Empresa A);
   - Escopos/módulos explícitos (ex.: apenas `minerva:read`, `minerva:publish`);
   - Opcionalmente restrito a projetos específicos;
   - Data de expiração e revogação instantânea.
3. O módulo MCP recebe o PAT no header `Authorization: Bearer hmd_live_...`, o SDK do Heimdall detecta o prefixo `hmd_` e valida/resolve o contexto (`user_id`, `org_id`, `roles`, `scopes`) na Heimdall API (com cache curto em memória).

### Jornada 6 — Comunicação Bidirecional em Malha (Módulo A ↔ Módulo B)
- **Ação de sistema (sem usuário):** Módulo A obtém token M2M (JWT Profile) no Zitadel e chama Módulo B.
- **Ação em nome do usuário (Delegação):** Módulo A (ex.: Ultron) faz **Token Exchange (RFC 8693)** trocando o token do usuário por um token direcionado ao Módulo B (ex.: Minerva), preservando `sub` e `org_id` e adicionando `act: svc_ultron`. O mesmo fluxo funciona na direção inversa (Minerva → Ultron ou entre quaisquer dois módulos).

---

## 3. Requisitos Não-Funcionais (Alvos de Projeto)

| Requisito | Meta / Diretriz |
| :--- | :--- |
| **Latência de Validação (Camada 1 — JWT)** | **< 2 ms** (validação criptográfica 100% local via cache de JWKS, sem chamada de rede). |
| **Latência de Decisão (Camada 2 — AuthZ / PAT)** | **< 15 ms p95** (Fastify + Postgres indexado + cache curto em memória/Redis com invalidação). |
| **Isolamento Multi-Tenant** | **Estrito por `org_id`** em tokens, PATs, políticas de recurso e auditoria. |
| **Revogação** | Revogação de PAT ou de permissão de projeto com efeito imediato (ou dentro da janela máxima de TTL de cache de 5–15s). |
| **Auditoria B2B** | Toda ação crítica registra `who` (`sub`), `where` (`org_id`), `via` (`act` / `pat_id`) e `what` (`resource` + `action`). |
| **Experiência "Plug & Play"** | Integrar um novo módulo (TS ou Python/MCP) deve exigir apenas instalar o SDK, configurar 3 variáveis de ambiente e aplicar decorators/middlewares. |
