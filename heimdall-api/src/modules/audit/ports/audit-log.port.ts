export interface AuditEventInput {
  orgId: string;
  actorUserId: string;
  actorModule?: string;
  eventType: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditLogRecord {
  id: string;
  orgId: string;
  actorUserId: string;
  actorModule: string | null;
  eventType: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface AuditLogFilter {
  orgId?: string;
  actorUserId?: string;
  eventType?: string;
  limit?: number;
}

export interface AuditLogPort {
  record(event: AuditEventInput): Promise<void>;
  list?(filter: AuditLogFilter): Promise<AuditLogRecord[]>;
}
