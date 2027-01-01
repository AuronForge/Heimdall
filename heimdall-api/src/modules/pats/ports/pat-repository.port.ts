export interface PatRecord {
  id: string;
  orgId: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  tokenHash: string;
  allowedModules: string[];
  scopes: string[];
  resourceFilter: Record<string, string[]> | null;
  lastUsedAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface CreatePatRecordInput {
  orgId: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  tokenHash: string;
  allowedModules: string[];
  scopes: string[];
  resourceFilter: Record<string, string[]> | null;
  expiresAt: Date;
}

export interface PatRepositoryPort {
  create(input: CreatePatRecordInput): Promise<PatRecord>;
  findByPrefix(tokenPrefix: string): Promise<PatRecord | null>;
  listByUserAndOrg(orgId: string, userId: string): Promise<PatRecord[]>;
  revoke(orgId: string, userId: string, patId: string): Promise<PatRecord | null>;
  touchLastUsed(patId: string): Promise<void>;
}
