#!/usr/bin/env node
/**
 * Heimdall - Zitadel Idempotent Bootstrap Script (ESM, zero dependencies, Node 20+)
 *
 * Provisions via Zitadel Management/Admin API:
 *  1. Project "AuronForge Hub" in the root organization
 *  2. Base org roles (org:owner, org:admin, org:member), module entitlement roles
 *     (module:*), and module-specific roles from zitadel/modules.config.json
 *  3. M2M Service Accounts for all 5 configured modules
 *  4. Initial organization "AuronForge" + Project Grant enabling configured modules/roles
 *
 * Usage:
 *   node zitadel/bootstrap.mjs --dry-run
 *   ZITADEL_URL=http://localhost:8080 ZITADEL_PAT=<token> node zitadel/bootstrap.mjs
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CONFIG_PATH = path.join(__dirname, 'modules.config.json');
const DEFAULT_PAT_FILE = path.resolve(__dirname, '..', 'machinekey', 'bootstrap-pat.txt');

function parseArgs(argv) {
  const options = {
    dryRun: process.env.DRY_RUN === 'true',
    configPath: DEFAULT_CONFIG_PATH,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run' || arg === '-n') {
      options.dryRun = true;
    } else if (arg === '--config' || arg === '-c') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error(`Missing value for ${arg}`);
      }
      options.configPath = path.resolve(next);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

function printHelp() {
  console.log(`Heimdall Zitadel Bootstrap

Usage:
  node zitadel/bootstrap.mjs [options]

Options:
  --dry-run, -n       Validate config and print the provisioning plan without calling Zitadel
  --config, -c <path> Path to modules.config.json (default: zitadel/modules.config.json)
  --help, -h          Show this help message

Environment variables (required for non-dry-run):
  ZITADEL_URL         Base URL of Zitadel (default: http://localhost:8080)
  ZITADEL_PAT         Personal Access Token (falls back to ./machinekey/bootstrap-pat.txt)
`);
}

async function loadAndValidateConfig(configPath) {
  const raw = await readFile(configPath, 'utf8');
  let config;
  try {
    config = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${configPath}: ${err.message}`);
  }

  if (!config?.hub?.projectName || !config?.hub?.defaultOrgName) {
    throw new Error('Config must define hub.projectName and hub.defaultOrgName');
  }
  if (!Array.isArray(config.hub.baseOrgRoles) || config.hub.baseOrgRoles.length === 0) {
    throw new Error('Config must define a non-empty hub.baseOrgRoles array');
  }
  if (!Array.isArray(config.modules) || config.modules.length === 0) {
    throw new Error('Config must define a non-empty modules array');
  }

  const seenModuleIds = new Set();
  const seenRoleKeys = new Set();
  const seenUsernames = new Set();

  for (const role of config.hub.baseOrgRoles) {
    if (!role.key || !role.displayName) {
      throw new Error(`Invalid baseOrgRole entry: ${JSON.stringify(role)}`);
    }
    if (seenRoleKeys.has(role.key)) {
      throw new Error(`Duplicate role key detected: ${role.key}`);
    }
    seenRoleKeys.add(role.key);
  }

  for (const mod of config.modules) {
    if (!mod.moduleId || !mod.entitlementRole || !mod.serviceAccount?.username || !mod.mcpProtectedResource) {
      throw new Error(`Invalid module configuration: ${JSON.stringify(mod)}`);
    }
    if (seenModuleIds.has(mod.moduleId)) {
      throw new Error(`Duplicate moduleId detected: ${mod.moduleId}`);
    }
    seenModuleIds.add(mod.moduleId);

    if (seenRoleKeys.has(mod.entitlementRole)) {
      throw new Error(`Duplicate entitlementRole detected: ${mod.entitlementRole}`);
    }
    seenRoleKeys.add(mod.entitlementRole);

    if (seenUsernames.has(mod.serviceAccount.username)) {
      throw new Error(`Duplicate serviceAccount.username detected: ${mod.serviceAccount.username}`);
    }
    seenUsernames.add(mod.serviceAccount.username);

    // Validate URL syntax for MCP protected resource
    try {
      new URL(mod.mcpProtectedResource);
    } catch {
      throw new Error(`Invalid mcpProtectedResource URL for module "${mod.moduleId}": ${mod.mcpProtectedResource}`);
    }

    if (!Array.isArray(mod.roles) || mod.roles.length === 0) {
      throw new Error(`Module "${mod.moduleId}" must define a non-empty roles array`);
    }
    for (const role of mod.roles) {
      if (!role.key || !role.displayName) {
        throw new Error(`Invalid role in module "${mod.moduleId}": ${JSON.stringify(role)}`);
      }
      if (seenRoleKeys.has(role.key)) {
        throw new Error(`Duplicate role key detected: ${role.key}`);
      }
      seenRoleKeys.add(role.key);
    }
  }

  return config;
}

function buildProvisioningPlan(config) {
  const allRoles = [
    ...config.hub.baseOrgRoles.map((r) => ({
      key: r.key,
      displayName: r.displayName,
      group: r.group ?? 'org',
    })),
    ...config.modules.flatMap((mod) => [
      {
        key: mod.entitlementRole,
        displayName: `Module Entitlement: ${mod.displayName}`,
        group: 'entitlement',
      },
      ...mod.roles.map((r) => ({
        key: r.key,
        displayName: r.displayName,
        group: r.group ?? mod.moduleId,
      })),
    ]),
  ];

  const serviceAccounts = config.modules.map((mod) => ({
    moduleId: mod.moduleId,
    placeholder: Boolean(mod.placeholder),
    username: mod.serviceAccount.username,
    name: mod.serviceAccount.name,
    description: mod.serviceAccount.description ?? '',
    accessTokenType: mod.serviceAccount.accessTokenType ?? 'ACCESS_TOKEN_TYPE_JWT',
    tokenExchangeEnabled: Boolean(mod.serviceAccount.tokenExchangeEnabled),
    mcpProtectedResource: mod.mcpProtectedResource,
  }));

  return {
    project: {
      name: config.hub.projectName,
      projectRoleAssertion: Boolean(config.hub.projectRoleAssertion ?? true),
      projectRoleCheck: Boolean(config.hub.projectRoleCheck ?? true),
    },
    roles: allRoles,
    serviceAccounts,
    organization: {
      name: config.hub.defaultOrgName,
      grantRoleKeys: allRoles.map((r) => r.key),
    },
  };
}

class ZitadelClient {
  constructor(baseUrl, pat) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.pat = pat;
  }

  async request(method, apiPath, body) {
    const url = `${this.baseUrl}${apiPath}`;
    const headers = {
      Authorization: `Bearer ${this.pat}`,
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { raw: text };
      }
    }

    if (!res.ok) {
      const detail = payload?.message || payload?.raw || res.statusText;
      const err = new Error(`Zitadel API ${method} ${apiPath} failed (${res.status}): ${detail}`);
      err.status = res.status;
      err.payload = payload;
      throw err;
    }

    return payload;
  }
}

async function resolvePat() {
  if (process.env.ZITADEL_PAT && !process.env.ZITADEL_PAT.startsWith('CHANGE_ME_')) {
    return process.env.ZITADEL_PAT.trim();
  }
  if (existsSync(DEFAULT_PAT_FILE)) {
    const token = (await readFile(DEFAULT_PAT_FILE, 'utf8')).trim();
    if (token) return token;
  }
  return null;
}

async function ensureProject(client, projectSpec) {
  const search = await client.request('POST', '/management/v1/projects/_search', {
    queries: [
      {
        nameQuery: {
          name: projectSpec.name,
          method: 'TEXT_QUERY_METHOD_EQUALS',
        },
      },
    ],
  });

  const existing = search?.result?.find((p) => p.name === projectSpec.name);
  if (existing) {
    console.log(`[OK] Project "${projectSpec.name}" already exists (id=${existing.id})`);
    return existing.id;
  }

  const created = await client.request('POST', '/management/v1/projects', {
    name: projectSpec.name,
    projectRoleAssertion: projectSpec.projectRoleAssertion,
    projectRoleCheck: projectSpec.projectRoleCheck,
  });
  console.log(`[CREATED] Project "${projectSpec.name}" (id=${created.id})`);
  return created.id;
}

async function ensureProjectRoles(client, projectId, roles) {
  const search = await client.request('POST', `/management/v1/projects/${projectId}/roles/_search`, {
    query: { limit: 500 },
  });
  const existingKeys = new Set((search?.result ?? []).map((r) => r.key));
  const missing = roles.filter((r) => !existingKeys.has(r.key));

  if (missing.length === 0) {
    console.log(`[OK] All ${roles.length} project roles already exist`);
    return;
  }

  await client.request('POST', `/management/v1/projects/${projectId}/roles/_bulk`, {
    roles: missing.map((r) => ({
      key: r.key,
      displayName: r.displayName,
      group: r.group,
    })),
  });
  console.log(`[CREATED] ${missing.length} project roles (${existingKeys.size} already existed)`);
}

async function ensureServiceAccounts(client, serviceAccounts) {
  for (const sa of serviceAccounts) {
    const search = await client.request('POST', '/management/v1/users/_search', {
      queries: [
        {
          userNameQuery: {
            userName: sa.username,
            method: 'TEXT_QUERY_METHOD_EQUALS',
          },
        },
      ],
    });

    const existing = search?.result?.find((u) => u.userName === sa.username);
    if (existing) {
      console.log(`[OK] Service Account "${sa.username}" already exists (id=${existing.id})`);
      continue;
    }

    const created = await client.request('POST', '/management/v1/users/machine', {
      userName: sa.username,
      name: sa.name,
      description: sa.description,
      accessTokenType: sa.accessTokenType,
    });
    console.log(`[CREATED] Service Account "${sa.username}" (id=${created.userId})`);
  }
}

async function ensureSmtpProvider(client) {
  const host = process.env.SMTP_HOST || 'mailpit:1025';
  const senderAddress = process.env.SMTP_SENDER_ADDRESS || 'no-reply@auronforge.local';
  const senderName = process.env.SMTP_SENDER_NAME || 'Heimdall by AuronForge';
  const replyToAddress = process.env.SMTP_REPLY_TO || senderAddress;
  const tls = String(process.env.SMTP_TLS || 'false').toLowerCase() === 'true';
  const user = process.env.SMTP_USER || '';
  const password = process.env.SMTP_PASSWORD || '';

  try {
    const existingList = await client.request('POST', '/admin/v1/smtp/_search', {});
    const existing = (existingList?.result ?? []).find((item) => item.host === host);
    if (existing) {
      if (existing.state !== 'SMTP_CONFIG_STATE_ACTIVE') {
        await client.request('POST', `/admin/v1/smtp/${existing.id}/_activate`, {});
        console.log(`[ACTIVATED] Zitadel SMTP provider "${host}" (id=${existing.id})`);
      } else {
        console.log(`[OK] Zitadel SMTP provider "${host}" already active (id=${existing.id})`);
      }
      return;
    }

    const created = await client.request('POST', '/admin/v1/smtp', {
      senderAddress,
      senderName,
      tls,
      host,
      user,
      password,
      replyToAddress,
      description: host.includes('resend') ? 'Resend Production SMTP' : 'Mailpit Local Dev SMTP',
    });

    const smtpId = created?.id;
    if (smtpId) {
      await client.request('POST', `/admin/v1/smtp/${smtpId}/_activate`, {});
      console.log(`[CREATED+ACTIVATED] Zitadel SMTP provider "${host}" (id=${smtpId})`);
    }
  } catch (err) {
    console.warn(`[WARN] Could not configure Zitadel SMTP provider automatically: ${err.message}`);
  }
}

async function ensureHeimdallBranding(client) {
  try {
    await client.request('PUT', '/admin/v1/policies/label', {
      primaryColor: '#00A6E2',
      hideLoginNameSuffix: true,
      warnColor: '#DC2626',
      backgroundColor: '#F5F6F8',
      fontColor: '#101419',
      primaryColorDark: '#00A6E2',
      backgroundColorDark: '#101419',
      warnColorDark: '#EF4444',
      fontColorDark: '#F5F6F8',
      disableWatermark: true,
      themeMode: 'THEME_MODE_DARK',
    });
    await client.request('POST', '/admin/v1/policies/label/_activate', {});
    console.log('[UPDATED] Zitadel Branding applied & activated (AuronForge Ink + Cyan #00A6E2)');
  } catch (err) {
    if (String(err.message).includes('not been changed')) {
      console.log('[OK] Zitadel Branding already up to date (AuronForge Ink + Cyan #00A6E2)');
      return;
    }
    console.warn(`[WARN] Could not apply Zitadel branding automatically: ${err.message}`);
  }
}

async function ensureSelfRegistrationDisabled(client) {
  try {
    const current = await client.request('GET', '/admin/v1/policies/login');
    const policy = current?.policy;
    if (!policy) return;
    if (policy.allowRegister === false) {
      console.log('[OK] Zitadel default login policy already has allowRegister=false (no self-signup)');
      return;
    }

    await client.request('PUT', '/admin/v1/policies/login', {
      allowUsernamePassword: policy.allowUsernamePassword ?? true,
      allowRegister: false,
      allowExternalIdp: policy.allowExternalIdp ?? true,
      forceMfa: policy.forceMfa ?? false,
      passwordlessType: policy.passwordlessType ?? 'PASSWORDLESS_TYPE_ALLOWED',
      hidePasswordReset: policy.hidePasswordReset ?? false,
      ignoreUnknownUsernames: policy.ignoreUnknownUsernames ?? true,
      defaultRedirectUri: policy.defaultRedirectUri ?? '',
      passwordCheckLifetime: policy.passwordCheckLifetime ?? '240h0m0s',
      externalLoginCheckLifetime: policy.externalLoginCheckLifetime ?? '240h0m0s',
      mfaInitSkipLifetime: policy.mfaInitSkipLifetime ?? '720h0m0s',
      secondFactorCheckLifetime: policy.secondFactorCheckLifetime ?? '18h0m0s',
      multiFactorCheckLifetime: policy.multiFactorCheckLifetime ?? '12h0m0s',
      allowDomainDiscovery: policy.allowDomainDiscovery ?? true,
      disableLoginWithEmail: policy.disableLoginWithEmail ?? false,
      disableLoginWithPhone: policy.disableLoginWithPhone ?? false,
      forceMfaLocalOnly: policy.forceMfaLocalOnly ?? false,
    });
    console.log('[UPDATED] Zitadel default login policy: allowRegister=false (self-registration disabled)');
  } catch (err) {
    console.warn(`[WARN] Could not enforce allowRegister=false automatically: ${err.message}`);
  }
}

async function ensureWebOidcApp(client, projectId) {
  const appName = 'heimdall-web';
  const search = await client.request('POST', `/management/v1/projects/${projectId}/apps/_search`, {
    queries: [
      {
        nameQuery: {
          name: appName,
          method: 'TEXT_QUERY_METHOD_EQUALS',
        },
      },
    ],
  });

  const existing = (search?.result ?? []).find((a) => a.name === appName);
  if (existing) {
    const clientId = existing.oidcConfig?.clientId ?? 'unknown';
    const currentUris = existing.oidcConfig?.redirectUris ?? [];
    if (!currentUris.includes('http://localhost:4306/callback')) {
      await client.request(
        'PUT',
        `/management/v1/projects/${projectId}/apps/${existing.id}/oidc_config`,
        {
          redirectUris: ['http://localhost:4306/callback'],
          postLogoutRedirectUris: ['http://localhost:4306'],
          responseTypes: ['OIDC_RESPONSE_TYPE_CODE'],
          grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
          appType: 'OIDC_APP_TYPE_USER_AGENT',
          authMethodType: 'OIDC_AUTH_METHOD_TYPE_NONE',
          devMode: true,
          accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
          accessTokenRoleAssertion: true,
          idTokenRoleAssertion: true,
          idTokenUserinfoAssertion: true,
        }
      );
      console.log(`[UPDATED] OIDC App "${appName}" redirectUri -> http://localhost:4306/callback (clientId=${clientId})`);
    } else {
      console.log(`[OK] OIDC App "${appName}" already exists (appId=${existing.id}, clientId=${clientId})`);
    }
    return clientId;
  }

  const created = await client.request('POST', `/management/v1/projects/${projectId}/apps/oidc`, {
    name: appName,
    redirectUris: ['http://localhost:4306/callback'],
    postLogoutRedirectUris: ['http://localhost:4306'],
    responseTypes: ['OIDC_RESPONSE_TYPE_CODE'],
    grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
    appType: 'OIDC_APP_TYPE_USER_AGENT',
    authMethodType: 'OIDC_AUTH_METHOD_TYPE_NONE',
    devMode: true,
    accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
    accessTokenRoleAssertion: true,
    idTokenRoleAssertion: true,
    idTokenUserinfoAssertion: true,
  });

  console.log(`[CREATED] OIDC App "${appName}" (appId=${created.appId}, clientId=${created.clientId})`);
  return created.clientId;
}

async function ensureOrganization(client, orgName) {
  const search = await client.request('POST', '/admin/v1/orgs/_search', {
    queries: [
      {
        nameQuery: {
          name: orgName,
          method: 'TEXT_QUERY_METHOD_EQUALS',
        },
      },
    ],
  });

  const existing = search?.result?.find((o) => o.name === orgName);
  if (existing) {
    console.log(`[OK] Organization "${orgName}" already exists (id=${existing.id})`);
    return existing.id;
  }

  const created = await client.request('POST', '/v2/organizations', {
    name: orgName,
  });
  const orgId = created.organizationId || created.id;
  console.log(`[CREATED] Organization "${orgName}" (id=${orgId})`);
  return orgId;
}

async function ensureProjectGrant(client, projectId, orgId, orgName, roleKeys) {
  const search = await client.request('POST', `/management/v1/projects/${projectId}/grants/_search`, {
    query: { limit: 100 },
  });

  const existing = (search?.result ?? []).find((g) => g.grantedOrgId === orgId);
  if (existing) {
    const currentKeys = new Set(existing.grantedRoleKeys ?? []);
    const mergedKeys = Array.from(new Set([...currentKeys, ...roleKeys]));
    if (mergedKeys.length === currentKeys.size) {
      console.log(`[OK] Project Grant for org "${orgName}" already up to date (grantId=${existing.grantId})`);
      return existing.grantId;
    }

    await client.request('PUT', `/management/v1/projects/${projectId}/grants/${existing.grantId}`, {
      roleKeys: mergedKeys,
    });
    console.log(`[UPDATED] Project Grant for org "${orgName}" now has ${mergedKeys.length} roles (grantId=${existing.grantId})`);
    return existing.grantId;
  }

  const created = await client.request('POST', `/management/v1/projects/${projectId}/grants`, {
    grantedOrgId: orgId,
    roleKeys,
  });
  console.log(`[CREATED] Project Grant for org "${orgName}" with ${roleKeys.length} roles (grantId=${created.grantId})`);
  return created.grantId;
}

function printDryRunPlan(configPath, plan) {
  console.log('========================================================================');
  console.log(' HEIMDALL ZITADEL BOOTSTRAP — DRY-RUN PLAN');
  console.log('========================================================================');
  console.log(`Config file : ${configPath}`);
  console.log(`Project     : ${plan.project.name} (roleAssertion=${plan.project.projectRoleAssertion}, roleCheck=${plan.project.projectRoleCheck})`);
  console.log(`Target Org  : ${plan.organization.name}`);
  console.log('');

  console.log(`[1] Project Roles (${plan.roles.length} total):`);
  for (const role of plan.roles) {
    console.log(`    - ${role.key.padEnd(22)} | group=${role.group.padEnd(12)} | ${role.displayName}`);
  }
  console.log('');

  console.log(`[2] M2M Service Accounts (${plan.serviceAccounts.length} total):`);
  for (const sa of plan.serviceAccounts) {
    const tag = sa.placeholder ? ' [placeholder]' : '';
    console.log(`    - ${sa.username.padEnd(14)} | module=${sa.moduleId.padEnd(10)} | tokenExchange=${sa.tokenExchangeEnabled} | mcp=${sa.mcpProtectedResource}${tag}`);
  }
  console.log('');

  console.log(`[3] Organization & Project Grant:`);
  console.log(`    - Ensure Org "${plan.organization.name}"`);
  console.log(`    - Ensure Project Grant on "${plan.project.name}" -> "${plan.organization.name}" with ${plan.organization.grantRoleKeys.length} role keys`);
  console.log('========================================================================');
  console.log('[DRY-RUN] Validation passed. No requests were sent to Zitadel.');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const config = await loadAndValidateConfig(options.configPath);
  const plan = buildProvisioningPlan(config);

  if (options.dryRun) {
    printDryRunPlan(options.configPath, plan);
    return;
  }

  const baseUrl = process.env.ZITADEL_URL || 'http://localhost:8080';
  const pat = await resolvePat();
  if (!pat) {
    throw new Error(
      `Missing ZITADEL_PAT environment variable (and ${DEFAULT_PAT_FILE} not found). ` +
      'Set ZITADEL_PAT or run with --dry-run to preview the plan.'
    );
  }

  const client = new ZitadelClient(baseUrl, pat);
  console.log(`Connecting to Zitadel at ${client.baseUrl}...`);

  await ensureSmtpProvider(client);
  await ensureHeimdallBranding(client);
  await ensureSelfRegistrationDisabled(client);
  const projectId = await ensureProject(client, plan.project);
  await ensureProjectRoles(client, projectId, plan.roles);
  await ensureWebOidcApp(client, projectId);
  await ensureServiceAccounts(client, plan.serviceAccounts);
  const orgId = await ensureOrganization(client, plan.organization.name);
  await ensureProjectGrant(client, projectId, orgId, plan.organization.name, plan.organization.grantRoleKeys);

  console.log('Bootstrap completed successfully.');
}

main().catch((err) => {
  console.error(`[ERROR] ${err.message}`);
  process.exit(1);
});
