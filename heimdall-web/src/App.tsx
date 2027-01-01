import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Building2,
  CheckCircle2,
  ClipboardList,
  Copy,
  KeyRound,
  Layers,
  LogIn,
  Plus,
  ShieldCheck,
  Trash2,
  UserCog,
  Users,
} from 'lucide-react';
import { AURONFORGE_HUB_MODULES } from './data/hub-modules.ts';
import {
  HeimdallApiClient,
  type AuditLogItem,
  type PatItem,
  type ResourceGrantItem,
  type WorkspaceItem,
} from './lib/api.ts';
import { buildAuthorizeUrl, exchangeAuthorizationCode, generatePkcePair } from './lib/oidc.ts';

type Tab = 'modules' | 'seats' | 'requests' | 'pats' | 'authz' | 'audit' | 'account' | 'workspaces';

interface SeatStateItem {
  orgId: string;
  moduleId: string;
  maxSeats: number;
  assignedUsers: string[];
}

interface AccessRequestUiItem {
  id: string;
  orgId: string;
  requestType: 'new_user' | 'module_access' | 'seat_upgrade' | 'resource_permission';
  summary: string;
  justification: string;
  status: 'pending' | 'approved' | 'rejected';
}

const INITIAL_WORKSPACES: WorkspaceItem[] = [
  {
    orgId: '406437933172654084',
    slug: 'auronforge',
    name: 'AuronForge',
    type: 'enterprise',
    modules: ['ultron', 'minerva', 'jarvis', 'pandora', 'alexandria'],
  },
  {
    orgId: 'org_personal_demo',
    slug: 'personal-eduardo',
    name: 'Workspace Pessoal',
    type: 'personal',
    modules: ['ultron', 'alexandria'],
  },
];

export function App() {
  const [activeTab, setActiveTab] = useState<Tab>('modules');
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>(INITIAL_WORKSPACES);
  const [activeOrgId, setActiveOrgId] = useState<string>(INITIAL_WORKSPACES[0].orgId);
  const [bearerToken, setBearerToken] = useState<string>('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Scoped PATs state
  const [pats, setPats] = useState<PatItem[]>([]);
  const [patName, setPatName] = useState('MCP Local - Minerva');
  const [patModules, setPatModules] = useState<string[]>(['minerva']);
  const [patProjectFilter, setPatProjectFilter] = useState('proj_x');
  const [patDays, setPatDays] = useState(30);
  const [justCreatedToken, setJustCreatedToken] = useState<string | null>(null);

  // Resource AuthZ state
  const [grants, setGrants] = useState<ResourceGrantItem[]>([]);
  const [grantUserId, setGrantUserId] = useState('user_demo_1');
  const [grantModuleId, setGrantModuleId] = useState('minerva');
  const [grantResourceType, setGrantResourceType] = useState('project');
  const [grantResourceId, setGrantResourceId] = useState('proj_x');
  const [grantAction, setGrantAction] = useState('publish');
  const [grantEffect, setGrantEffect] = useState<'allow' | 'deny'>('allow');
  const [checkResult, setCheckResult] = useState<string | null>(null);

  // New enterprise workspace state
  const [newOrgName, setNewOrgName] = useState('');

  // Seats & Access Requests state
  const [seatQuotas, setSeatQuotas] = useState<SeatStateItem[]>([
    { orgId: '406437933172654084', moduleId: 'ultron', maxSeats: 5, assignedUsers: ['eduardo@auronforge.ai', 'colega1@auronforge.ai'] },
    { orgId: '406437933172654084', moduleId: 'minerva', maxSeats: 3, assignedUsers: ['eduardo@auronforge.ai'] },
  ]);
  const [seatModuleId, setSeatModuleId] = useState('ultron');
  const [seatUserEmail, setSeatUserEmail] = useState('');
  const [seatMaxInput, setSeatMaxInput] = useState(5);

  const [accessRequests, setAccessRequests] = useState<AccessRequestUiItem[]>([
    {
      id: 'req-001',
      orgId: '406437933172654084',
      requestType: 'seat_upgrade',
      summary: 'Ultron: aumentar de 5 para 10 assentos',
      justification: 'Entrada de novos engenheiros no MVP',
      status: 'pending',
    },
  ]);
  const [reqType, setReqType] = useState<AccessRequestUiItem['requestType']>('new_user');
  const [reqSummary, setReqSummary] = useState('');
  const [reqJustification, setReqJustification] = useState('');

  // Audit Log state
  const [auditEvents, setAuditEvents] = useState<AuditLogItem[]>([]);
  const [auditFilterEvent, setAuditFilterEvent] = useState('');

  // Account Profile & Password state
  const [profileFirstName, setProfileFirstName] = useState('Eduardo');
  const [profileLastName, setProfileLastName] = useState('AuronForge');
  const [profileDisplayName, setProfileDisplayName] = useState('Eduardo AuronForge');
  const [profileEmail, setProfileEmail] = useState('eduardo@auronforge.ai');
  const [profilePhone, setProfilePhone] = useState('');
  const [profileLang, setProfileLang] = useState('pt-BR');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.orgId === activeOrgId) ?? workspaces[0],
    [workspaces, activeOrgId]
  );

  const apiUrl = import.meta.env.VITE_HEIMDALL_API_URL || 'http://localhost:8080';
  const issuerUrl = import.meta.env.VITE_ZITADEL_ISSUER_URL || 'http://localhost:8080';
  const clientId = import.meta.env.VITE_ZITADEL_CLIENT_ID || '';
  const redirectUri = import.meta.env.VITE_OIDC_REDIRECT_URI || `${window.location.origin}/callback`;

  const api = useMemo(
    () => new HeimdallApiClient(apiUrl, () => bearerToken || null),
    [apiUrl, bearerToken]
  );

  // OIDC PKCE /callback handler
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (!code || !clientId || clientId.startsWith('CHANGE_ME')) return;

    const verifier = sessionStorage.getItem('heimdall_pkce_verifier');
    if (!verifier) return;

    sessionStorage.removeItem('heimdall_pkce_verifier');
    exchangeAuthorizationCode({ issuerUrl, clientId, redirectUri }, { code, codeVerifier: verifier })
      .then((tokens) => {
        setBearerToken(tokens.access_token);
        window.history.replaceState({}, document.title, '/');
        setStatusMessage('Login OIDC PKCE via Zitadel concluído com sucesso!');
      })
      .catch((err) => {
        setStatusMessage(`Falha no callback OIDC: ${(err as Error).message}`);
      });
  }, [clientId, issuerUrl, redirectUri]);

  async function handleOidcLogin() {
    if (!clientId || clientId.startsWith('CHANGE_ME')) {
      setStatusMessage(
        'Configure VITE_ZITADEL_CLIENT_ID no .env para redirecionar ao Zitadel OIDC PKCE, ou cole um JWT de teste no campo de token.'
      );
      return;
    }
    const { verifier, challenge } = await generatePkcePair();
    sessionStorage.setItem('heimdall_pkce_verifier', verifier);
    const url = buildAuthorizeUrl(
      { issuerUrl, clientId, redirectUri },
      { codeChallenge: challenge, state: crypto.randomUUID(), orgId: activeWorkspace.orgId }
    );
    window.location.href = url;
  }

  function toggleModuleInWorkspace(moduleId: string) {
    setWorkspaces((prev) =>
      prev.map((w) => {
        if (w.orgId !== activeWorkspace.orgId) return w;
        const exists = w.modules.includes(moduleId);
        const nextModules = exists
          ? w.modules.filter((m) => m !== moduleId)
          : [...w.modules, moduleId];
        return { ...w, modules: nextModules };
      })
    );
    setStatusMessage(`Entitlement atualizado no contexto local (${activeWorkspace.name}).`);
  }

  async function handleSyncModules() {
    if (!bearerToken) {
      setStatusMessage('Cole um Bearer JWT com papel org:owner/org:admin para sincronizar com o heimdall-api.');
      return;
    }
    try {
      await api.syncWorkspaceModules(activeWorkspace.orgId, activeWorkspace.modules);
      setStatusMessage(`Módulos sincronizados com o Zitadel para ${activeWorkspace.name}.`);
    } catch (err) {
      setStatusMessage((err as Error).message);
    }
  }

  async function handleCreatePat() {
    const resourceFilter =
      patProjectFilter.trim() && patModules.length === 1
        ? { [`${patModules[0]}:project`]: patProjectFilter.split(',').map((s) => s.trim()).filter(Boolean) }
        : null;

    if (bearerToken) {
      try {
        const created = await api.createPat({
          name: patName,
          allowed_modules: patModules,
          scopes: patModules.map((m) => `${m}:read`),
          resource_filter: resourceFilter,
          expires_in_days: patDays,
        });
        setJustCreatedToken(created.plainToken);
        setPats((prev) => [created, ...prev]);
        setStatusMessage('Scoped PAT emitido via heimdall-api.');
        return;
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }

    // Preview local quando sem Bearer configurado
    const mockPrefix = `hmd_live_${Math.random().toString(16).slice(2, 10)}`;
    const mockPlain = `${mockPrefix}_preview_only_connect_api_for_live_token`;
    const localPat: PatItem = {
      id: crypto.randomUUID(),
      orgId: activeWorkspace.orgId,
      name: patName,
      tokenPrefix: mockPrefix,
      allowedModules: patModules,
      scopes: patModules.map((m) => `${m}:read`),
      resourceFilter,
      expiresAt: new Date(Date.now() + patDays * 86_400_000).toISOString(),
      revokedAt: null,
      createdAt: new Date().toISOString(),
    };
    setJustCreatedToken(mockPlain);
    setPats((prev) => [localPat, ...prev]);
    setStatusMessage('PAT gerado em modo preview local (conecte um Bearer JWT para persistir no heimdall-api).');
  }

  async function handleRevokePat(patId: string) {
    if (bearerToken) {
      try {
        await api.revokePat(patId);
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }
    setPats((prev) =>
      prev.map((p) => (p.id === patId ? { ...p, revokedAt: new Date().toISOString() } : p))
    );
    setStatusMessage('PAT revogado imediatamente.');
  }

  async function handleCreateGrant() {
    if (bearerToken) {
      try {
        const created = await api.createGrant({
          org_id: activeWorkspace.orgId,
          user_id: grantUserId,
          module_id: grantModuleId,
          resource_type: grantResourceType,
          resource_id: grantResourceId,
          action: grantAction,
          effect: grantEffect,
        });
        setGrants((prev) => [created, ...prev]);
        setStatusMessage('Permissão por recurso registrada no PDP.');
        return;
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }

    const localGrant: ResourceGrantItem = {
      id: crypto.randomUUID(),
      orgId: activeWorkspace.orgId,
      userId: grantUserId,
      moduleId: grantModuleId,
      resourceType: grantResourceType,
      resourceId: grantResourceId,
      action: grantAction,
      effect: grantEffect,
      grantedBy: 'local_preview',
      expiresAt: null,
      createdAt: new Date().toISOString(),
    };
    setGrants((prev) => [localGrant, ...prev]);
    setStatusMessage('Permissão registrada em modo preview local.');
  }

  async function handleSimulateCheck() {
    if (bearerToken) {
      try {
        const res = await api.checkAuthz({
          org_id: activeWorkspace.orgId,
          user_id: grantUserId,
          module_id: grantModuleId,
          resource_type: grantResourceType,
          resource_id: grantResourceId,
          action: grantAction,
        });
        setCheckResult(`${res.allowed ? 'ALLOWED' : 'DENIED'} (${res.decision})`);
        return;
      } catch (err) {
        setCheckResult(`Erro: ${(err as Error).message}`);
        return;
      }
    }

    const matching = grants.filter(
      (g) =>
        g.orgId === activeWorkspace.orgId &&
        g.userId === grantUserId &&
        g.moduleId === grantModuleId &&
        g.resourceType === grantResourceType &&
        (g.resourceId === grantResourceId || g.resourceId === '*') &&
        (g.action === grantAction || g.action === '*')
    );
    const hasDeny = matching.some((g) => g.effect === 'deny');
    const hasAllow = matching.some((g) => g.effect === 'allow');
    setCheckResult(hasDeny ? 'DENIED (explicit deny)' : hasAllow ? 'ALLOWED (allow)' : 'DENIED (default_deny)');
  }

  function handleCreateWorkspace() {
    if (!newOrgName.trim()) return;
    const slug = newOrgName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const created: WorkspaceItem = {
      orgId: `org_${slug}_${Date.now().toString().slice(-4)}`,
      slug,
      name: newOrgName.trim(),
      type: 'enterprise',
      modules: ['ultron', 'minerva'],
    };
    setWorkspaces((prev) => [...prev, created]);
    setActiveOrgId(created.orgId);
    setNewOrgName('');
    setStatusMessage(`Workspace "${created.name}" criado e selecionado.`);
  }

  async function handleAssignSeat() {
    const user = seatUserEmail.trim();
    if (!user) return;
    if (bearerToken) {
      try {
        await api.assignSeat(activeWorkspace.orgId, seatModuleId, user);
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }
    const current = seatQuotas.find((s) => s.orgId === activeWorkspace.orgId && s.moduleId === seatModuleId);
    if (!current) {
      setSeatQuotas((prev) => [
        ...prev,
        { orgId: activeWorkspace.orgId, moduleId: seatModuleId, maxSeats: seatMaxInput, assignedUsers: [user] },
      ]);
      setSeatUserEmail('');
      setStatusMessage(`Assento de ${seatModuleId} atribuído a ${user}.`);
      return;
    }
    if (current.assignedUsers.includes(user)) {
      setStatusMessage(`${user} já possui assento ativo em ${seatModuleId}.`);
      return;
    }
    if (current.assignedUsers.length >= current.maxSeats) {
      setStatusMessage(
        `Limite de assentos atingido para ${seatModuleId} (${current.assignedUsers.length}/${current.maxSeats}). Solicite upgrade de assentos.`
      );
      return;
    }
    setSeatQuotas((prev) =>
      prev.map((s) =>
        s.orgId === activeWorkspace.orgId && s.moduleId === seatModuleId
          ? { ...s, assignedUsers: [...s.assignedUsers, user] }
          : s
      )
    );
    setSeatUserEmail('');
    setStatusMessage(`Assento de ${seatModuleId} atribuído a ${user}.`);
  }

  async function handleRevokeSeat(moduleId: string, user: string) {
    if (bearerToken) {
      try {
        await api.revokeSeat(activeWorkspace.orgId, moduleId, user);
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }
    setSeatQuotas((prev) =>
      prev.map((s) =>
        s.orgId === activeWorkspace.orgId && s.moduleId === moduleId
          ? { ...s, assignedUsers: s.assignedUsers.filter((u) => u !== user) }
          : s
      )
    );
    setStatusMessage(`Assento de ${user} em ${moduleId} liberado.`);
  }

  async function handleUpdateSeatLimit(moduleId: string, maxSeats: number) {
    if (bearerToken) {
      try {
        await api.setSeatQuota(activeWorkspace.orgId, moduleId, { enabled: true, max_seats: maxSeats });
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }
    setSeatQuotas((prev) => {
      const exists = prev.some((s) => s.orgId === activeWorkspace.orgId && s.moduleId === moduleId);
      if (!exists) {
        return [...prev, { orgId: activeWorkspace.orgId, moduleId, maxSeats, assignedUsers: [] }];
      }
      return prev.map((s) =>
        s.orgId === activeWorkspace.orgId && s.moduleId === moduleId ? { ...s, maxSeats } : s
      );
    });
    setStatusMessage(`Cota de ${moduleId} atualizada para ${maxSeats} assentos.`);
  }

  async function handleSubmitRequest() {
    if (!reqSummary.trim()) return;
    let id = `req-${Date.now().toString().slice(-4)}`;
    if (bearerToken) {
      try {
        const created = await api.submitAccessRequest({
          org_id: activeWorkspace.orgId,
          request_type: reqType,
          payload: { summary: reqSummary.trim() },
          justification: reqJustification.trim() || null,
        });
        id = created.id;
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }
    setAccessRequests((prev) => [
      {
        id,
        orgId: activeWorkspace.orgId,
        requestType: reqType,
        summary: reqSummary.trim(),
        justification: reqJustification.trim(),
        status: 'pending',
      },
      ...prev,
    ]);
    setReqSummary('');
    setReqJustification('');
    setStatusMessage('Solicitação enviada para a fila de aprovação da AuronForge.');
  }

  async function handleReviewRequest(id: string, decision: 'approved' | 'rejected') {
    if (bearerToken) {
      try {
        await api.reviewAccessRequest(id, { decision });
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }
    setAccessRequests((prev) => prev.map((r) => (r.id === id ? { ...r, status: decision } : r)));
    setStatusMessage(`Solicitação ${id} marcada como ${decision === 'approved' ? 'APROVADA' : 'REJEITADA'}.`);
  }

  async function handleRefreshAudit() {
    if (!bearerToken) {
      setStatusMessage('Cole um Bearer JWT (ou faça login via Zitadel SSO) para carregar eventos reais do /v1/audit.');
      return;
    }
    try {
      const res = await api.listAuditLogs({
        orgId: activeWorkspace.orgId,
        eventType: auditFilterEvent.trim() || undefined,
        limit: 50,
      });
      setAuditEvents(res.events);
      setStatusMessage(`${res.events.length} eventos de auditoria carregados.`);
    } catch (err) {
      setStatusMessage((err as Error).message);
    }
  }

  async function handleSaveProfile() {
    if (!profileFirstName.trim() || !profileLastName.trim()) {
      setStatusMessage('Nome e sobrenome são obrigatórios.');
      return;
    }
    if (bearerToken) {
      try {
        await api.updateMyProfile({
          first_name: profileFirstName.trim(),
          last_name: profileLastName.trim(),
          display_name: profileDisplayName.trim() || undefined,
          email: profileEmail.trim() || undefined,
          phone: profilePhone.trim() || null,
          preferred_language: profileLang,
        });
        setStatusMessage('Dados cadastrais atualizados no Zitadel com sucesso!');
        return;
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }
    setStatusMessage('Dados cadastrais salvos em modo preview local (conecte via Zitadel SSO para persistir).');
  }

  async function handleChangePassword() {
    if (!currentPassword || !newPassword) {
      setStatusMessage('Preencha a senha atual e a nova senha.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatusMessage('A confirmação da nova senha não confere.');
      return;
    }
    if (newPassword.length < 8 || !/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      setStatusMessage('A nova senha deve ter 8+ caracteres, maiúscula, minúscula e número.');
      return;
    }
    if (bearerToken) {
      try {
        await api.changeMyPassword({
          current_password: currentPassword,
          new_password: newPassword,
        });
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setStatusMessage('Senha alterada com sucesso no Zitadel!');
        return;
      } catch (err) {
        setStatusMessage((err as Error).message);
        return;
      }
    }
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setStatusMessage('Política de senha validada (conecte via Zitadel SSO para aplicar a troca real).');
  }

  const visiblePats = pats.filter((p) => p.orgId === activeWorkspace.orgId);
  const visibleGrants = grants.filter((g) => g.orgId === activeWorkspace.orgId);
  const visibleSeats = seatQuotas.filter((s) => s.orgId === activeWorkspace.orgId);
  const visibleRequests = accessRequests.filter((r) => r.orgId === activeWorkspace.orgId);

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <img
            src="/brand/heimdall-horizontal-dark.svg"
            alt="Heimdall by AuronForge"
            style={{ width: '100%', maxWidth: 210, height: 'auto', display: 'block' }}
          />
        </div>

        <nav className="nav">
          <button className={activeTab === 'modules' ? 'active' : ''} onClick={() => setActiveTab('modules')}>
            <Layers size={16} /> Módulos &amp; Entitlements
          </button>
          <button className={activeTab === 'seats' ? 'active' : ''} onClick={() => setActiveTab('seats')}>
            <Users size={16} /> Assentos &amp; Equipe
          </button>
          <button className={activeTab === 'requests' ? 'active' : ''} onClick={() => setActiveTab('requests')}>
            <ClipboardList size={16} /> Solicitações de Acesso
          </button>
          <button className={activeTab === 'pats' ? 'active' : ''} onClick={() => setActiveTab('pats')}>
            <KeyRound size={16} /> Scoped PATs (MCP)
          </button>
          <button className={activeTab === 'authz' ? 'active' : ''} onClick={() => setActiveTab('authz')}>
            <ShieldCheck size={16} /> Permissões por Recurso
          </button>
          <button className={activeTab === 'audit' ? 'active' : ''} onClick={() => setActiveTab('audit')}>
            <Activity size={16} /> Auditoria
          </button>
          <button className={activeTab === 'account' ? 'active' : ''} onClick={() => setActiveTab('account')}>
            <UserCog size={16} /> Minha Conta &amp; Segurança
          </button>
          <button className={activeTab === 'workspaces' ? 'active' : ''} onClick={() => setActiveTab('workspaces')}>
            <Building2 size={16} /> Workspaces (Tenants)
          </button>
        </nav>

        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="field">
            <label>Bearer JWT (Opcional / Dev)</label>
            <input
              type="password"
              placeholder="Cole JWT do Zitadel..."
              value={bearerToken}
              onChange={(e) => setBearerToken(e.target.value)}
            />
          </div>
          <button className="btn primary" onClick={handleOidcLogin}>
            <LogIn size={15} /> Entrar via Zitadel SSO
          </button>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <h2 style={{ margin: 0, fontSize: 20 }}>Portal Self-Service do Heimdall</h2>
            <p className="muted">
              Isolamento estrito por <code>org_id</code> — Workspace ativo: <code>{activeWorkspace.orgId}</code>
            </p>
          </div>

          <div className="workspace-switcher">
            <span className={`pill ${activeWorkspace.type}`}>{activeWorkspace.type}</span>
            <select
              aria-label="Selecionar Workspace"
              value={activeWorkspace.orgId}
              onChange={(e) => {
                setActiveOrgId(e.target.value);
                setJustCreatedToken(null);
                setCheckResult(null);
              }}
            >
              {workspaces.map((w) => (
                <option key={w.orgId} value={w.orgId}>
                  {w.name} ({w.type === 'personal' ? 'Pessoal' : 'Empresa'})
                </option>
              ))}
            </select>
          </div>
        </header>

        {statusMessage && <div className="banner">{statusMessage}</div>}

        {activeTab === 'modules' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0 }}>Módulos Habilitados em {activeWorkspace.name}</h3>
                <p className="muted">
                  Apenas módulos habilitados abaixo entram no token OIDC/PAT deste workspace (Camada 1).
                </p>
              </div>
              <button className="btn primary" onClick={handleSyncModules}>
                <CheckCircle2 size={15} /> Sincronizar com Zitadel
              </button>
            </div>

            <div className="card-grid">
              {AURONFORGE_HUB_MODULES.map((mod) => {
                const enabled = activeWorkspace.modules.includes(mod.id);
                return (
                  <div key={mod.id} className="card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <h3>{mod.name}</h3>
                      <span className={`pill ${enabled ? 'active' : 'denied'}`}>
                        {enabled ? 'Contratado' : 'Bloqueado'}
                      </span>
                    </div>
                    <p className="muted">{mod.tagline}</p>
                    <p className="muted">
                      Entitlement: <code>module:{mod.id}</code>
                    </p>
                    <button
                      className={`btn ${enabled ? 'danger' : 'primary'}`}
                      onClick={() => toggleModuleInWorkspace(mod.id)}
                    >
                      {enabled ? 'Revogar Módulo' : 'Habilitar Módulo'}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {activeTab === 'seats' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card">
              <h3>Alocação e Trava de Assentos — {activeWorkspace.name}</h3>
              <p className="muted">
                Auto-cadastro está bloqueado no Zitadel. Atribua assentos por módulo respeitando o limite contratado (<code>max_seats</code>).
              </p>
              <div className="form-row">
                <div className="field">
                  <label>Módulo</label>
                  <select value={seatModuleId} onChange={(e) => setSeatModuleId(e.target.value)}>
                    {activeWorkspace.modules.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>E-mail / User ID do funcionário</label>
                  <input
                    placeholder="joao@empresa.com"
                    value={seatUserEmail}
                    onChange={(e) => setSeatUserEmail(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Limite Contratado (Super Admin)</label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={seatMaxInput}
                    onChange={(e) => setSeatMaxInput(Number(e.target.value))}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button className="btn primary" onClick={handleAssignSeat}>
                  <Plus size={15} /> Atribuir Assento
                </button>
                <button className="btn" onClick={() => handleUpdateSeatLimit(seatModuleId, seatMaxInput)}>
                  Atualizar Cota ({seatModuleId}: {seatMaxInput})
                </button>
              </div>
            </div>

            <div className="card-grid">
              {visibleSeats.map((s) => {
                const full = s.assignedUsers.length >= s.maxSeats;
                return (
                  <div key={s.moduleId} className="card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <h3 style={{ textTransform: 'capitalize' }}>{s.moduleId}</h3>
                      <span className={`pill ${full ? 'denied' : 'active'}`}>
                        {s.assignedUsers.length} / {s.maxSeats} assentos
                      </span>
                    </div>
                    {s.assignedUsers.length === 0 ? (
                      <p className="muted">Nenhum assento alocado.</p>
                    ) : (
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                        {s.assignedUsers.map((u) => (
                          <li key={u} style={{ marginBottom: 6, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <span>{u}</span>
                            <button className="btn danger" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => handleRevokeSeat(s.moduleId, u)}>
                              Liberar
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {activeTab === 'requests' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card">
              <h3>Solicitar Novos Usuários, Assentos ou Permissões</h3>
              <p className="muted">
                Empresas solicitam novos acessos aqui; a equipe AuronForge (<code>platform:super_admin</code>) revisa e aprova na fila abaixo.
              </p>
              <div className="form-row">
                <div className="field">
                  <label>Tipo de Solicitação</label>
                  <select value={reqType} onChange={(e) => setReqType(e.target.value as AccessRequestUiItem['requestType'])}>
                    <option value="new_user">Novo Usuário</option>
                    <option value="seat_upgrade">Upgrade de Assentos</option>
                    <option value="module_access">Liberar Novo Módulo</option>
                    <option value="resource_permission">Permissão em Projeto/Recurso</option>
                  </select>
                </div>
                <div className="field">
                  <label>Resumo do Pedido</label>
                  <input
                    placeholder="Ex: Cadastrar maria@empresa.com no Ultron"
                    value={reqSummary}
                    onChange={(e) => setReqSummary(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Justificativa</label>
                  <input
                    placeholder="Opcional"
                    value={reqJustification}
                    onChange={(e) => setReqJustification(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <button className="btn primary" onClick={handleSubmitRequest}>
                  <Plus size={15} /> Enviar Solicitação
                </button>
              </div>
            </div>

            <div className="card">
              <h3>Fila de Solicitações ({activeWorkspace.name})</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>Tipo</th>
                    <th>Resumo</th>
                    <th>Status</th>
                    <th>Revisão (AuronForge)</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRequests.map((r) => (
                    <tr key={r.id}>
                      <td><code>{r.requestType}</code></td>
                      <td>
                        <div>{r.summary}</div>
                        {r.justification && <div className="muted">{r.justification}</div>}
                      </td>
                      <td>
                        <span className={`pill ${r.status === 'approved' ? 'active' : r.status === 'rejected' ? 'denied' : 'enterprise'}`}>
                          {r.status}
                        </span>
                      </td>
                      <td style={{ display: 'flex', gap: 6 }}>
                        {r.status === 'pending' ? (
                          <>
                            <button className="btn primary" onClick={() => handleReviewRequest(r.id, 'approved')}>Aprovar</button>
                            <button className="btn danger" onClick={() => handleReviewRequest(r.id, 'rejected')}>Rejeitar</button>
                          </>
                        ) : (
                          <span className="muted">Finalizado</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {activeTab === 'pats' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card">
              <h3>Emitir Scoped PAT para MCP Local / CLI</h3>
              <p className="muted">
                O token gerado fica permanentemente isolado ao workspace <strong>{activeWorkspace.name}</strong>.
              </p>
              <div className="form-row">
                <div className="field">
                  <label>Nome do Token</label>
                  <input value={patName} onChange={(e) => setPatName(e.target.value)} />
                </div>
                <div className="field">
                  <label>Filtro de Projetos (opcional, separado por vírgula)</label>
                  <input
                    value={patProjectFilter}
                    onChange={(e) => setPatProjectFilter(e.target.value)}
                    placeholder="proj_x, proj_y"
                  />
                </div>
                <div className="field">
                  <label>Expiração (dias)</label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={patDays}
                    onChange={(e) => setPatDays(Number(e.target.value))}
                  />
                </div>
              </div>

              <div className="field">
                <label>Módulos permitidos neste PAT</label>
                <div className="checkbox-row">
                  {activeWorkspace.modules.map((modId) => (
                    <label key={modId} className="checkbox-chip">
                      <input
                        type="checkbox"
                        checked={patModules.includes(modId)}
                        onChange={(e) =>
                          setPatModules((prev) =>
                            e.target.checked ? [...prev, modId] : prev.filter((m) => m !== modId)
                          )
                        }
                      />
                      {modId}
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <button className="btn primary" onClick={handleCreatePat} disabled={patModules.length === 0}>
                  <Plus size={15} /> Gerar Scoped PAT
                </button>
              </div>

              {justCreatedToken && (
                <div className="token-box">
                  <span>{justCreatedToken}</span>
                  <button
                    className="btn"
                    onClick={() => navigator.clipboard?.writeText(justCreatedToken)}
                  >
                    <Copy size={14} /> Copiar
                  </button>
                </div>
              )}
            </div>

            <div className="card">
              <h3>PATs em {activeWorkspace.name}</h3>
              {visiblePats.length === 0 ? (
                <p className="muted">Nenhum PAT emitido ainda neste workspace.</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Nome</th>
                      <th>Prefixo</th>
                      <th>Módulos</th>
                      <th>Status</th>
                      <th>Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePats.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}</td>
                        <td>
                          <code>{p.tokenPrefix}</code>
                        </td>
                        <td>{p.allowedModules.join(', ')}</td>
                        <td>
                          <span className={`pill ${p.revokedAt ? 'denied' : 'active'}`}>
                            {p.revokedAt ? 'Revogado' : 'Ativo'}
                          </span>
                        </td>
                        <td>
                          {!p.revokedAt && (
                            <button className="btn danger" onClick={() => handleRevokePat(p.id)}>
                              <Trash2 size={14} /> Revogar
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {activeTab === 'authz' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card">
              <h3>Permissões por Recurso (Camada 2 — PDP)</h3>
              <p className="muted">
                Defina poderes granulares (ex.: usuário só pode <code>publish</code> no <code>project:proj_x</code> da Minerva).
              </p>

              <div className="form-row">
                <div className="field">
                  <label>User ID (sub)</label>
                  <input value={grantUserId} onChange={(e) => setGrantUserId(e.target.value)} />
                </div>
                <div className="field">
                  <label>Módulo</label>
                  <select value={grantModuleId} onChange={(e) => setGrantModuleId(e.target.value)}>
                    {AURONFORGE_HUB_MODULES.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Resource Type</label>
                  <input value={grantResourceType} onChange={(e) => setGrantResourceType(e.target.value)} />
                </div>
                <div className="field">
                  <label>Resource ID</label>
                  <input value={grantResourceId} onChange={(e) => setGrantResourceId(e.target.value)} />
                </div>
                <div className="field">
                  <label>Action</label>
                  <input value={grantAction} onChange={(e) => setGrantAction(e.target.value)} />
                </div>
                <div className="field">
                  <label>Effect</label>
                  <select value={grantEffect} onChange={(e) => setGrantEffect(e.target.value as 'allow' | 'deny')}>
                    <option value="allow">allow</option>
                    <option value="deny">deny</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button className="btn primary" onClick={handleCreateGrant}>
                  <Plus size={15} /> Conceder / Salvar Política
                </button>
                <button className="btn" onClick={handleSimulateCheck}>
                  <ShieldCheck size={15} /> Simular Check PDP
                </button>
                {checkResult && (
                  <span className={`pill ${checkResult.startsWith('ALLOWED') ? 'active' : 'denied'}`}>
                    {checkResult}
                  </span>
                )}
              </div>
            </div>

            <div className="card">
              <h3>Políticas Ativas em {activeWorkspace.name}</h3>
              {visibleGrants.length === 0 ? (
                <p className="muted">Nenhuma política de recurso cadastrada neste workspace.</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Usuário</th>
                      <th>Recurso</th>
                      <th>Ação</th>
                      <th>Efeito</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleGrants.map((g) => (
                      <tr key={g.id}>
                        <td><code>{g.userId}</code></td>
                        <td><code>{g.moduleId}:{g.resourceType}:{g.resourceId}</code></td>
                        <td><code>{g.action}</code></td>
                        <td>
                          <span className={`pill ${g.effect === 'allow' ? 'active' : 'denied'}`}>
                            {g.effect}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {activeTab === 'audit' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card">
              <h3>Trilha de Auditoria — {activeWorkspace.name}</h3>
              <p className="muted">
                Registra emissões/revogações de PAT, atribuição de assentos, aprovações de solicitações e alterações de permissão por projeto.
              </p>
              <div className="form-row">
                <div className="field">
                  <label>Filtrar por evento (opcional)</label>
                  <input
                    placeholder="Ex: seats.assigned, pat.created, access_request.approved"
                    value={auditFilterEvent}
                    onChange={(e) => setAuditFilterEvent(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <button className="btn primary" onClick={handleRefreshAudit}>
                  <Activity size={15} /> Carregar Auditoria (/v1/audit)
                </button>
              </div>
            </div>

            <div className="card">
              <h3>Eventos Recentes</h3>
              {auditEvents.length === 0 ? (
                <p className="muted">Nenhum evento carregado ainda. Clique em "Carregar Auditoria" com um Bearer JWT ativo.</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Data/Hora</th>
                      <th>Evento</th>
                      <th>Ator</th>
                      <th>Alvo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td><code>{new Date(ev.createdAt).toLocaleString('pt-BR')}</code></td>
                        <td><code>{ev.eventType}</code></td>
                        <td><code>{ev.actorUserId}{ev.actorModule ? ` (${ev.actorModule})` : ''}</code></td>
                        <td><code>{ev.targetType ? `${ev.targetType}:${ev.targetId ?? ''}` : '-'}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {activeTab === 'account' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card">
              <h3>Alterações Cadastrais (Perfil)</h3>
              <p className="muted">
                Atualize seus dados cadastrais sincronizados diretamente com o Zitadel (<code>PUT /v1/account/me</code>).
              </p>
              <div className="form-row">
                <div className="field">
                  <label>Nome</label>
                  <input value={profileFirstName} onChange={(e) => setProfileFirstName(e.target.value)} />
                </div>
                <div className="field">
                  <label>Sobrenome</label>
                  <input value={profileLastName} onChange={(e) => setProfileLastName(e.target.value)} />
                </div>
                <div className="field">
                  <label>Nome de Exibição</label>
                  <input value={profileDisplayName} onChange={(e) => setProfileDisplayName(e.target.value)} />
                </div>
                <div className="field">
                  <label>E-mail</label>
                  <input type="email" value={profileEmail} onChange={(e) => setProfileEmail(e.target.value)} />
                </div>
                <div className="field">
                  <label>Telefone (opcional)</label>
                  <input placeholder="+55 11 99999-0000" value={profilePhone} onChange={(e) => setProfilePhone(e.target.value)} />
                </div>
                <div className="field">
                  <label>Idioma Preferido</label>
                  <select value={profileLang} onChange={(e) => setProfileLang(e.target.value)}>
                    <option value="pt-BR">Português (Brasil)</option>
                    <option value="en-US">English (US)</option>
                  </select>
                </div>
              </div>
              <div>
                <button className="btn primary" onClick={handleSaveProfile}>
                  <CheckCircle2 size={15} /> Salvar Alterações Cadastrais
                </button>
              </div>
            </div>

            <div className="card">
              <h3>Troca de Senha</h3>
              <p className="muted">
                Exige mínimo de 8 caracteres, letra maiúscula, minúscula e número (<code>POST /v1/account/me/password</code>).
              </p>
              <div className="form-row">
                <div className="field">
                  <label>Senha Atual</label>
                  <input
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Nova Senha</label>
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Confirmar Nova Senha</label>
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button className="btn primary" onClick={handleChangePassword}>
                  <KeyRound size={15} /> Alterar Senha
                </button>
                <a
                  className="btn"
                  href={`${issuerUrl}/ui/login`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: 'none' }}
                >
                  Esqueci minha senha (via Zitadel / E-mail)
                </a>
              </div>
            </div>
          </section>
        )}

        {activeTab === 'workspaces' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card">
              <h3>Criar Workspace Empresarial (Parceiro / Cliente B2B)</h3>
              <div className="form-row">
                <div className="field">
                  <label>Nome da Organização</label>
                  <input
                    placeholder="Ex: Empresa Parceira Alpha"
                    value={newOrgName}
                    onChange={(e) => setNewOrgName(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <button className="btn primary" onClick={handleCreateWorkspace}>
                  <Plus size={15} /> Criar Organização
                </button>
              </div>
            </div>

            <div className="card-grid">
              {workspaces.map((w) => (
                <div key={w.orgId} className="card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3>{w.name}</h3>
                    <span className={`pill ${w.type}`}>{w.type}</span>
                  </div>
                  <p className="muted">org_id: <code>{w.orgId}</code></p>
                  <p className="muted">Módulos: {w.modules.join(', ') || 'nenhum'}</p>
                  <button
                    className={`btn ${w.orgId === activeWorkspace.orgId ? 'primary' : ''}`}
                    onClick={() => setActiveOrgId(w.orgId)}
                  >
                    {w.orgId === activeWorkspace.orgId ? 'Workspace Ativo' : 'Trocar para este Workspace'}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
