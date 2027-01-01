export type WorkspaceType = 'personal' | 'enterprise';
export type WorkspaceStatus = 'active' | 'suspended' | 'archived';

export interface WorkspaceRecord {
  orgId: string;
  slug: string;
  name: string;
  type: WorkspaceType;
  ownerUserId: string;
  status: WorkspaceStatus;
  modules: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateWorkspaceRecordInput {
  orgId: string;
  slug: string;
  name: string;
  type: WorkspaceType;
  ownerUserId: string;
  modules: string[];
}

export interface WorkspaceRepositoryPort {
  findById(orgId: string): Promise<WorkspaceRecord | null>;
  findPersonalByOwner(ownerUserId: string): Promise<WorkspaceRecord | null>;
  create(input: CreateWorkspaceRecordInput): Promise<WorkspaceRecord>;
  replaceModules(orgId: string, modules: string[]): Promise<WorkspaceRecord | null>;
}
