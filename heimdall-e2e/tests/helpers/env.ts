import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const heimdallRoot = path.resolve(repoRoot, '..');

function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  return dotenv.parse(fs.readFileSync(filePath, 'utf-8'));
}

export interface E2eEnvConfig {
  gatewayUrl: string;
  databaseUrl: string;
}

export function loadE2eEnv(): E2eEnvConfig {
  const localEnv = parseEnvFile(path.join(repoRoot, '.env'));
  const apiEnv = parseEnvFile(path.join(heimdallRoot, 'heimdall-api', '.env'));
  const infraEnv = parseEnvFile(path.join(heimdallRoot, 'heimdall-infra', '.env'));

  const gatewayUrl = (
    process.env.HEIMDALL_GATEWAY_URL ||
    localEnv.HEIMDALL_GATEWAY_URL ||
    apiEnv.ZITADEL_ISSUER_URL ||
    'http://localhost:8080'
  ).replace(/\/+$/, '');

  let databaseUrl =
    process.env.DATABASE_URL ||
    localEnv.DATABASE_URL ||
    apiEnv.DATABASE_URL ||
    '';

  if (!databaseUrl && infraEnv.POSTGRES_PASSWORD) {
    databaseUrl = `postgres://postgres:${encodeURIComponent(infraEnv.POSTGRES_PASSWORD)}@localhost:5432/heimdall`;
  }

  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL não encontrado. Configure em heimdall-e2e/.env, heimdall-api/.env ou heimdall-infra/.env.'
    );
  }

  return { gatewayUrl, databaseUrl };
}
