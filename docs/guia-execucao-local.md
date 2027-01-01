# Guia de Execução Local — Heimdall by AuronForge

Este guia explica passo a passo como subir, configurar, testar e operar toda a plataforma **Heimdall** na sua máquina local (Windows PowerShell ou Linux/macOS).

---

## 1. Pré-requisitos

- **Docker Desktop** rodando (com Docker Compose v2)
- **Node.js 22+** (`npm`)
- **Python 3.11+** *(necessário apenas para rodar os testes do `heimdall-sdk-python` e `heimdall-e2e` Python)*
- **Git**

> **Dicas para Windows (PowerShell):**
> - Se o PowerShell bloquear `npm`, use **`npm.cmd`** no lugar de `npm`.
> - Se sua rede/antivírus interceptar HTTPS no `npm install` (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`), defina antes:
>   ```powershell
>   $env:NODE_OPTIONS='--use-system-ca'
>   ```

---

## 2. Mapa de Portas Locais

| Serviço | Porta | URL Local | Observação |
| :--- | :---: | :--- | :--- |
| **Heimdall Web (Portal)** | `4306` | `http://localhost:4306` | OIDC PKCE callback em `/callback` |
| **Heimdall API (Fastify)** | `4307` | `http://localhost:4307` | Também exposta via Caddy em `:8080/v1/*` |
| **Caddy Gateway + Zitadel** | `8080` | `http://localhost:8080/ui/console` | Console IdP, OIDC, OAuth 2.1 e `/v1/*` |
| **Mailpit (E-mails Dev)** | `8025` / `1025` | `http://localhost:8025` | Caixa de entrada local (convites e reset de senha) |
| **Grafana** *(observability)* | `3001` | `http://localhost:3001` | Login padrão: `admin` / `heimdall-grafana` |
| **Prometheus** *(observability)* | `9090` | `http://localhost:9090` | Scrape `/v1/metrics` + regras de alerta |
| **Loki** *(observability)* | `3100` | `http://localhost:3100/ready` | Logs agregados (via Grafana → Explore) |
| **PostgreSQL 16** | `5432` | `localhost:5432` | Bancos isolados: `zitadel` e `heimdall` |
| **Redis 7** | `6379` | `localhost:6379` | Cache distribuído Fail-Open |

*(A porta `3000` fica livre para a **Minerva** e outros apps Next.js.)*

---

## 3. Passo a Passo — Primeira Subida

Assumindo a raiz do repositório em:
```powershell
cd D:\workspace\git\projetos-auronforge\auronforge-ai-hub\heimdall
```

### Passo 1 — Infraestrutura Core (`heimdall-infra`)

1. Entre na pasta e crie o `.env` (caso ainda não exista):
   ```powershell
   cd heimdall-infra
   Copy-Item .env.example .env
   ```
2. No `.env`, substitua os valores `CHANGE_ME_*`. Para gerar a `ZITADEL_MASTERKEY` (**obrigatório ter exatamente 32 caracteres**):
   ```powershell
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```
3. Suba PostgreSQL, Redis, Zitadel, Caddy e Mailpit aguardando healthcheck:
   ```powershell
   docker compose up -d --wait
   ```
4. Execute o bootstrap idempotente do Zitadel (cria o projeto `AuronForge Hub`, 24 roles, 5 Service Accounts M2M, App OIDC `heimdall-web`, SMTP Mailpit, Branding AuronForge e Org `AuronForge`):
   ```powershell
   node zitadel/bootstrap.mjs
   ```
   > **Anote** dois valores exibidos no log do bootstrap:
   > - `Project "AuronForge Hub" (id=...)` → `ZITADEL_HUB_PROJECT_ID` (para `heimdall-api/.env`)
   > - `OIDC App "heimdall-web" (..., clientId=...)` → `VITE_ZITADEL_CLIENT_ID` (para `heimdall-web/.env`)

5. *(Opcional)* Suba também a stack de **Observabilidade** (Prometheus, Grafana, Loki e Promtail):
   ```powershell
   docker compose --profile observability up -d
   ```

---

### Passo 2 — Backend (`heimdall-api` na porta `4307`)

Em um novo terminal:
```powershell
cd D:\workspace\git\projetos-auronforge\auronforge-ai-hub\heimdall\heimdall-api
```
1. Instale as dependências:
   ```powershell
   npm.cmd install
   ```
2. Configure o `.env` (a partir de `.env.example`):
   - `PORT=4307`
   - `DATABASE_URL=postgres://postgres:<SENHA_DO_INFRA_ENV>@localhost:5432/heimdall`
   - `REDIS_URL=redis://localhost:6379`
   - `ZITADEL_MANAGEMENT_PAT=<conteudo de ../heimdall-infra/machinekey/bootstrap-pat.txt>`
   - `ZITADEL_HUB_PROJECT_ID=<ID_DO_PROJETO_NO_BOOTSTRAP>`
3. Aplique as migrations (`001` e `002`):
   ```powershell
   npm.cmd run migrate
   ```
4. Suba a API em modo desenvolvimento:
   ```powershell
   npm.cmd run dev
   ```
   Valide em `http://localhost:8080/v1/health` e `http://localhost:8080/v1/docs` (Swagger).

---

### Passo 3 — Portal Web (`heimdall-web` na porta `4306`)

Em outro terminal:
```powershell
cd D:\workspace\git\projetos-auronforge\auronforge-ai-hub\heimdall\heimdall-web
```
1. Instale as dependências:
   ```powershell
   npm.cmd install
   ```
2. Configure o `.env` (a partir de `.env.example`):
   ```env
   VITE_HEIMDALL_API_URL=http://localhost:8080
   VITE_ZITADEL_ISSUER_URL=http://localhost:8080
   VITE_ZITADEL_CLIENT_ID=<CLIENT_ID_DO_BOOTSTRAP>
   VITE_OIDC_REDIRECT_URI=http://localhost:4306/callback
   ```
3. Suba o portal:
   ```powershell
   npm.cmd run dev
   ```
   Acesse **`http://localhost:4306`**.

---

## 4. Uso Diário (quando já está configurado)

1. Abra o **Docker Desktop** e garanta os containers de pé:
   ```powershell
   cd heimdall-infra
   docker compose up -d
   # Opcional (com Grafana/Prometheus/Loki):
   docker compose --profile observability up -d
   ```
2. Terminal 1 — API:
   ```powershell
   cd heimdall-api; npm.cmd run dev
   ```
3. Terminal 2 — Web:
   ```powershell
   cd heimdall-web; npm.cmd run dev
   ```

---

## 5. Como Rodar Todos os Testes

### `heimdall-api` (unitários + Redis + resiliência)
```powershell
cd heimdall-api
npm.cmd run typecheck
npm.cmd test
```

### `heimdall-web`
```powershell
cd heimdall-web
npm.cmd test
npm.cmd run build
```

### `heimdall-sdk-ts`
```powershell
cd heimdall-sdk-ts
npm.cmd test
npm.cmd run build
```

### `heimdall-sdk-python`
```powershell
cd heimdall-sdk-python
.\.venv\Scripts\pytest.exe -v
```
*(Se o `.venv` ainda não existir: `python -m venv .venv; .\.venv\Scripts\pip.exe install -e ".[dev]"`)*

### `heimdall-e2e` (contra Zitadel + Caddy + PostgreSQL reais)
```powershell
cd heimdall-e2e
npm.cmd run test:e2e
..\heimdall-sdk-python\.venv\Scripts\pytest.exe python\test_mcp_e2e.py -v
```

---

## 6. Como Conectar os Módulos do Hub ao Heimdall Local

Defina estas variáveis de ambiente nos módulos integrados (**Ultron**, **Minerva**, **Jarvis**, **Alexandria**):

```env
HEIMDALL_ENABLED=true
HEIMDALL_ISSUER_URL=http://localhost:8080
HEIMDALL_API_URL=http://localhost:8080
# Para impor bloqueio estrito nas rotas HTTP do Ultron:
HEIMDALL_ENFORCE_AUTH=true
```

---

## 7. Manutenção, Backup e Troubleshooting

- **Ver e-mails enviados pelo Zitadel (convites / reset de senha):** abra `http://localhost:8025` (Mailpit).
- **Backup local dos bancos PostgreSQL (`zitadel` e `heimdall`):**
  ```powershell
  cd heimdall-infra
  .\postgres\backup.ps1
  ```
- **Parar toda a infra (mantendo dados):**
  ```powershell
  cd heimdall-infra
  docker compose --profile observability down
  ```
- **Reset total do ambiente local (apaga volumes e recria do zero):**
  ```powershell
  cd heimdall-infra
  docker compose --profile observability down -v
  Remove-Item -Recurse -Force machinekey\*
  docker compose up -d --wait
  node zitadel/bootstrap.mjs
  ```
- **Porta `8080` ou `4307` retorna 502 no `/v1/*`:** verifique se `heimdall-api` está rodando na porta `4307` e se `HEIMDALL_API_UPSTREAM=host.docker.internal:4307` está configurado em `heimdall-infra/.env`.
