# Guia de Deploy em Produção (Self-Hosted Cloud / VPS)

Este guia mostra como subir o **Heimdall by AuronForge** em produção com **Docker Compose** em qualquer servidor Linux (Hetzner, DigitalOcean, Oracle Cloud, Coolify, Dokploy, Portainer ou servidor on-premises).

---

## 1. Pré-requisitos do Servidor

- **VPS Linux** (Ubuntu 22.04/24.04 ou Debian 12) com:
  - **Mínimo (núcleo — 6 containers):** `2 vCPU`, `4 GB RAM`, `40 GB SSD`
  - **Com observabilidade (10 containers):** `4 vCPU`, `8 GB RAM`, `60 GB SSD`
- **Docker Engine + Docker Compose v2** instalados
- **Domínio / DNS:** registro `A` apontando `auth.auronforge.ai` (ou seu domínio) para o IP público do servidor
- **Firewall (UFW / Security Group):** liberar **apenas** `22/tcp` (SSH), `80/tcp` e `443/tcp` (e `443/udp` para HTTP/3). **Não** expor `5432`, `6379` ou `4307`.
- **Conta no Resend** (domínio verificado + API Key `re_...`) para envio de e-mails de convite e recuperação de senha.

---

## 2. Preparar o Ambiente no Servidor

```bash
git clone -b develop https://github.com/AuronForge/Heimdall.git /opt/heimdall
cd /opt/heimdall/heimdall-infra

cp .env.prod.example .env.prod
chmod 600 .env.prod
```

Edite `.env.prod` preenchendo:
1. `HEIMDALL_DOMAIN` (ex.: `auth.auronforge.ai`)
2. Senhas fortes de PostgreSQL (`POSTGRES_PASSWORD`, `ZITADEL_DB_PASSWORD`, `HEIMDALL_DB_PASSWORD`)
3. `ZITADEL_MASTERKEY` com **exatamente 32 caracteres** (`openssl rand -hex 16`) — **guarde uma cópia em cofre de senhas**
4. Credenciais SMTP do Resend (`SMTP_PASSWORD=re_...`)

---

## 3. Primeiro Boot (Infra + Zitadel + Bootstrap)

No primeiro deploy, subimos primeiro o banco, Redis, Zitadel e Caddy para gerar o token de bootstrap e criar o projeto `AuronForge Hub`:

```bash
# 1. Subir PostgreSQL, Redis e Zitadel
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d postgres redis zitadel

# 2. Aguardar Zitadel ficar healthy e capturar o PAT gerado
cat ./machinekey/bootstrap-pat.txt
```

Cole o valor em `ZITADEL_PAT` no arquivo `.env.prod`. Em seguida, suba o **Caddy** (para ativar o HTTPS automático Let's Encrypt) e rode o **bootstrap idempotente**:

```bash
# 3. Subir Caddy para emitir o certificado HTTPS em auth.auronforge.ai
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d caddy

# 4. Executar bootstrap do Zitadel (cria Projeto, 24 Roles, App OIDC PKCE, 5 M2M SAs, Branding e SMTP Resend)
set -a && source .env.prod && set +a
node zitadel/bootstrap.mjs
```

Ao final do `bootstrap.mjs`, copie da saída:
- `projectId` → cole em `ZITADEL_HUB_PROJECT_ID` no `.env.prod`
- `clientId` do app `heimdall-web` → cole em `VITE_ZITADEL_CLIENT_ID` no `.env.prod`

---

## 4. Subir a Stack Completa (API + Portal Web)

### Opção A — Buildando direto no servidor
```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

### Opção B — Puxando imagens prontas do GHCR (mais rápido, sem compilar na VPS)
No GitHub Actions (`.github/workflows/cd-containers.yml`), cada push em `develop`, `release/*`, `main` ou tag `v*` publica automaticamente:
- `ghcr.io/auronforge/heimdall-api:<tag>`
- `ghcr.io/auronforge/heimdall-web:<tag>`

> **Dica:** para a imagem `heimdall-web` já sair do GHCR com o `VITE_ZITADEL_CLIENT_ID` e `HEIMDALL_DOMAIN` de produção, cadastre ambos em **Settings → Secrets and variables → Actions → Variables** no repositório `AuronForge/Heimdall`.

No servidor, descomente `HEIMDALL_API_IMAGE` e `HEIMDALL_WEB_IMAGE` no `.env.prod` e rode:
```bash
# Se o pacote GHCR for privado, faça login uma vez com um GitHub PAT (read:packages):
# echo "$GHCR_TOKEN" | docker login ghcr.io -u <usuario> --password-stdin

docker compose -f docker-compose.prod.yml --env-file .env.prod pull
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --no-build
```

O container `heimdall-api` executa automaticamente as **migrations SQL** (`node dist/shared/db/migrate.js`) antes de iniciar o servidor Fastify.

### Verificar saúde
```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
curl -fsS https://auth.auronforge.ai/healthz
curl -fsS https://auth.auronforge.ai/v1/ready
```

Acesse **`https://auth.auronforge.ai`** no navegador!

---

## 5. Observabilidade (Opcional)

Para subir Prometheus, Grafana, Loki e Promtail (expostos apenas em `127.0.0.1`, nunca na internet pública):

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod --profile observability up -d
```

Acesse o Grafana com segurança via túnel SSH:
```bash
ssh -L 3001:127.0.0.1:3001 usuario@seu-servidor
# Abra http://localhost:3001
```

---

## 6. Backup Automatizado (Cron Diário)

Adicione ao `crontab -e` do servidor para realizar backup diário às 03:00 (retenção de 14 dias):

```cron
0 3 * * * cd /opt/heimdall/heimdall-infra && /opt/heimdall/heimdall-infra/postgres/backup.sh >> /var/log/heimdall-backup.log 2>&1
```

*(Recomendado: sincronizar `/opt/heimdall/heimdall-infra/backups` para um bucket S3/Cloudflare R2 com `rclone`.)*
