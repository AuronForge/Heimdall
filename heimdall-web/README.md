# Heimdall Web

Portal Self-Service & Admin do **Heimdall by AuronForge** (React 19 + TypeScript + Vite), alinhado ao sistema visual do **AuronForge AI Hub** (`#101419`, `#00A6E2`, `#71D1F6`, `#FFC400`).

## Funcionalidades (7 Abas)
1. **Módulos & Entitlements:** habilita/revoga os 5 módulos do Hub (`Ultron`, `Minerva`, `Jarvis`, `Pandora`, `Alexandria`) e sincroniza Project Grants com o Zitadel.
2. **Assentos & Equipe:** alocação/liberação de funcionários por módulo com contador `usados / max_seats` e trava rígida.
3. **Solicitações de Acesso:** envio de pedidos (`new_user`, `seat_upgrade`, `module_access`, `resource_permission`) e fila de revisão (`Aprovar` / `Rejeitar`) para `platform:super_admin`.
4. **Scoped PATs (MCP Local):** emissão de tokens `hmd_live_*` isolados ao `org_id` ativo com filtro opcional de projetos e revogação imediata.
5. **Permissões por Recurso (Camada 2):** gestão de `resource_grants` (`allow`/`deny`) + simulador ao vivo do `/v1/authz/check`.
6. **Auditoria:** consulta da trilha `/v1/audit` filtrada por evento e workspace.
7. **Workspaces (Tenants):** seletor Pessoal ↔ Empresas + criação de novas organizações B2B.

## Autenticação OIDC PKCE
- Fluxo `Authorization Code + PKCE (S256)` integrado ao Zitadel com callback automático em `/callback` e troca de contexto isolada via scope `urn:zitadel:iam:org:id:{orgId}`.

## Como rodar
```bash
npm install
cp .env.example .env
npm test
npm run dev
```
Acesse `http://localhost:4306`.
