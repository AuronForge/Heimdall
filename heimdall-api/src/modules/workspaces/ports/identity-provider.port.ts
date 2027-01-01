export interface UserProfileRecord {
  userId: string;
  firstName: string;
  lastName: string;
  displayName: string;
  email: string;
  phone?: string | null;
  preferredLanguage?: string;
}

export interface UpdateUserProfileInput {
  userId: string;
  firstName: string;
  lastName: string;
  displayName?: string;
  email?: string;
  phone?: string | null;
  preferredLanguage?: string;
}

export interface IdentityProviderPort {
  createOrganization(input: { name: string; slug: string }): Promise<{ orgId: string }>;
  syncProjectGrant(input: { orgId: string; enabledModules: string[] }): Promise<void>;
  grantUserModuleRole?(input: { orgId: string; userId: string; moduleId: string }): Promise<void>;
  revokeUserModuleRole?(input: { orgId: string; userId: string; moduleId: string }): Promise<void>;
  getUserProfile?(userId: string): Promise<UserProfileRecord>;
  updateUserProfile?(input: UpdateUserProfileInput): Promise<UserProfileRecord>;
  changeUserPassword?(input: {
    userId: string;
    currentPassword: string;
    newPassword: string;
  }): Promise<void>;
  requestPasswordReset?(input: { userId: string }): Promise<void>;
}
