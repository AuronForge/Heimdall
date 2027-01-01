# Heimdall by AuronForge — Brand Book & Identidade Visual (Alinhado ao AI Hub)

Este Brand Book alinha o **Heimdall** milimetricamente ao sistema visual unificado do **AuronForge AI Hub** (`Ultron`, `Minerva`, `Jarvis`, `Pandora` e `Alexandria`).

---

## 1. DNA Visual da Família AuronForge

Todos os módulos do Hub compartilham o mesmo sistema de construção:
- **Símbolo vetorial SVG puro (`viewBox="0 0 128 128"`):** geometria facetada/poligonal nas 4 tonalidades da escala **Petrol + Cyan AuronForge** (`#71D1F6`, `#00A6E2`, `#006B95`, `#0F4C68` / `#082A3A`), com **1 núcleo focal em Forge Gold (`#FFC400`)**.
- **Wordmark + Endorsement padronizados:** `Inter` Bold (`font-size="50"`, `letter-spacing="-0.04em"`) + `by AuronForge` em `#8B98A8` (dark) / `#647286` + dot `#FFC400` (light).
- **App Icon / Favicon padronizados:** badge quadrado arredondado (`rx="28"`) em `petrol-900` (`#0B3A50`) com borda `#1B5875`.

### Símbolo do Heimdall: *Bifrost Sentinel Shield*
- **Conceito:** Escudo/portão hexagonal facetado (remetendo ao hexágono da marca-mãe AuronForge) protegendo uma cavidade interna em `petrol-950` (`#082A3A`) com feixes internos da Bifrost (`#71D1F6` / `#00A6E2`) e, no centro, o **núcleo sentinela/fechadura em Forge Gold (`#FFC400`)** — ecoando diretamente o losango central de Minerva e Jarvis e a gema de Pandora.

---

## 2. Kit Oficial de Assets (`heimdall/brand/`)

Seguindo a mesma estrutura de `jarvis/brand/` e `alexandria/brand/`:

- `brand/logos/heimdall-horizontal-dark.svg` — Lockup horizontal (dark UI / sidebar / docs)
- `brand/logos/heimdall-horizontal-light.svg` — Lockup horizontal (light UI / propostas)
- `brand/logos/heimdall-mark-dark.svg` — Símbolo isolado (dark)
- `brand/logos/heimdall-mark-light.svg` — Símbolo isolado (light)
- `brand/logos/heimdall-icon-app.svg` — App icon (`rx="28"`, `#0B3A50`)
- `brand/logos/favicon.svg` — Favicon SVG vetorial
- `brand/tokens/heimdall-tailwind.theme.css` — Tokens Tailwind CSS v4 oficiais

---

## 3. Paleta de Cores Oficial (AuronForge Parent + Heimdall)

| Token | Nome | Hex | Uso Principal |
| :--- | :--- | :--- | :--- |
| `--color-ink` | **AuronForge Ink** | `#101419` | Fundo principal (dark canvas / Zitadel login) |
| `--color-paper` | **AuronForge Paper** | `#F5F6F8` | Texto principal (dark) / fundo (light) |
| `--color-heimdall-500` | **AuronForge Cyan** | `#00A6E2` | Cor primária de ação, foco, MCP ativo e facetas |
| `--color-heimdall-300` | **Sky Highlight** | `#71D1F6` | Realces superiores do símbolo e badges técnicas |
| `--color-forge-gold` | **Forge Gold** | `#FFC400` | Núcleo sentinela, acento da marca-mãe e pendências |
| `--color-petrol-700` | **Petrol 700** | `#006B95` | Facetas médias e superfícies secundárias |
| `--color-petrol-800` | **Petrol 800** | `#0F4C68` | Facetas sombreadas e bordas elevadas |
| `--color-petrol-900` | **Petrol 900** | `#0B3A50` | Fundo do App Icon / cards de destaque |
| `--color-petrol-950` | **Petrol 950** | `#082A3A` | Cavidade interna do escudo / superfícies profundas |
| `--color-authz-allow` | **Allow Emerald** | `#10B981` | Permissão concedida (`ALLOW`), assento disponível |
| `--color-authz-deny` | **Deny Crimson** | `#EF4444` | Bloqueio (`DENY`), limite de assentos, revogação |

---

## 4. Tipografia
- **UI & Wordmark:** `Inter`, system-ui, -apple-system, BlinkMacSystemFont, sans-serif *(idêntica aos 5 módulos do Hub)*
- **Código / Claims / PATs / IDs:** `JetBrains Mono`, ui-monospace, monospace

---

## 5. Branding no Zitadel (Login UI)

| Propriedade Zitadel | Dark Mode (Padrão) | Light Mode |
| :--- | :--- | :--- |
| **Primary Color** | `#00A6E2` | `#00A6E2` |
| **Background Color** | `#101419` | `#F5F6F8` |
| **Font Color** | `#F5F6F8` | `#101419` |
| **Warn Color** | `#EF4444` | `#DC2626` |
| **Hide Login Name Suffix** | `true` | `true` |
| **Disable Watermark** | `true` | `true` |
