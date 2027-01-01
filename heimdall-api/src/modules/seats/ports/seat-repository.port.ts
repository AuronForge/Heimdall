export interface SeatQuotaSummary {
  orgId: string;
  moduleId: string;
  enabled: boolean;
  maxSeats: number;
  usedSeats: number;
  availableSeats: number;
  assignedUserIds: string[];
}

export interface SeatAssignmentRecord {
  id: string;
  orgId: string;
  moduleId: string;
  userId: string;
  assignedBy: string;
  assignedAt: Date;
}

export interface SeatRepositoryPort {
  setModuleQuota(input: {
    orgId: string;
    moduleId: string;
    enabled: boolean;
    maxSeats: number;
  }): Promise<SeatQuotaSummary>;
  getSummaryByOrg(orgId: string): Promise<SeatQuotaSummary[]>;
  assignSeat(input: {
    orgId: string;
    moduleId: string;
    userId: string;
    assignedBy: string;
  }): Promise<SeatAssignmentRecord>;
  revokeSeat(input: {
    orgId: string;
    moduleId: string;
    userId: string;
  }): Promise<SeatAssignmentRecord | null>;
}
