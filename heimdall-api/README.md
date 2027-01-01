# Heimdall API

**Control Plane, Camada 2 de Autorização (PDP), Governança B2B (Assentos & Solicitações) e Scoped PATs** do ecossistema **Heimdall** (AuronForge AI Hub).

Construído em **TypeScript + Node.js + Fastify** seguindo **Monolito Modular + Arquitetura Hexagonal (Ports & Adapters)**.

---

## Módulos Internos
- **`workspaces`**: Gestão de Workspace Pessoal e Workspaces Empresariais + sincronização de módulos no Zitadel (`IdentityProviderPort` → `ZitadelIdentityAdapter` protegido por **Circuit Breaker**).
- **`authz`**: Policy Decision Point (Camada 2) por recurso específico (`POST /v1/authz/check`, `/check-batch`, `/grants`) com cache curto e invalidação imediata.
- **`pats`**: Emissão, revogação instantânea e introspecção de Scoped PATs (`hmd_live_*`) para clientes MCP locais (`POST /v1/pats`, `/v1/pats/introspect`).
- **`seats`**: Trava transacional (`SELECT ... FOR UPDATE`) de assentos por módulo (`max_seats`) com sync automático `Assento ↔ Role` no Zitadel (`GET /v1/workspaces/:orgId/seats`, `PUT .../quota`, `POST/DELETE .../seats`).
- **`requests`**: Fila de solicitações de acesso (`new_user`, `module_access`, `seat_upgrade`, `resource_permission`) com **execução automática** ao aprovar (`POST /v1/access-requests`, `POST .../:id/review`).
- **`audit`**: Trilha de auditoria multi-tenant gravada no Postgres e consultável via `GET /v1/audit`.

## Resiliência & Observabilidade
- **Cache Fail-Open (`ResilientCacheAdapter`):** usa `RedisCacheAdapter` (`REDIS_URL`) com fallback automático para `InMemoryLruCacheAdapter`.
- **Circuit Breaker:** protege chamadas ao Zitadel (`503 circuit_open` após 5 falhas consecutivas).
- **Rate Limiting:** `@fastify/rate-limit` com respostas RFC 9457 (`429 rate_limit_exceeded`).
- **Logs Estruturados (Pino):** JSON com `reqId` (`x-request-id`) e **redação automática (`[REDACTED]`)** de segredos/tokens.
- **Métricas Prometheus:** `GET /v1/metrics` (HTTP, latência histograma, decisões AuthZ, cache hit/miss, introspecções PAT, bloqueios de assento e estado do Circuit Breaker).
- **Probes:** `GET /v1/health` (liveness) e `GET /v1/ready` (readiness, retorna `503` se Postgres indisponível).

## Como rodar localmente
```bash
npm install
cp .env.example .env
npm run migrate
npm test
npm run dev
```
- **Swagger / OpenAPI:** `http://localhost:8080/v1/docs` (ou `http://localhost:3000/v1/docs`)
- **Métricas Prometheus:** `http://localhost:8080/v1/metrics`
