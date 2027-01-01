import { HeimdallError, ValidationError } from '../../../shared/errors.js';
import type { AuditLogPort } from '../../audit/ports/audit-log.port.js';
import type {
  IdentityProviderPort,
  UpdateUserProfileInput,
  UserProfileRecord,
} from '../../workspaces/ports/identity-provider.port.js';

export function validatePasswordStrength(newPassword: string, currentPassword?: string): void {
  if (newPassword.length < 8) {
    throw new ValidationError('A nova senha deve ter pelo menos 8 caracteres.');
  }
  if (!/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
    throw new ValidationError(
      'A nova senha deve conter letras maiúsculas, minúsculas e ao menos um número.'
    );
  }
  if (currentPassword && newPassword === currentPassword) {
    throw new ValidationError('A nova senha não pode ser igual à senha atual.');
  }
}

export class AccountService {
  constructor(
    private readonly idp: IdentityProviderPort,
    private readonly audit: AuditLogPort
  ) {}

  async getProfile(userId: string): Promise<UserProfileRecord> {
    if (!this.idp.getUserProfile) {
      throw new HeimdallError('not_supported', 'Identity provider does not support profile lookup', 501);
    }
    return this.idp.getUserProfile(userId);
  }

  async updateProfile(input: UpdateUserProfileInput & { orgId: string }): Promise<UserProfileRecord> {
    if (!this.idp.updateUserProfile) {
      throw new HeimdallError('not_supported', 'Identity provider does not support profile updates', 501);
    }

    const updated = await this.idp.updateUserProfile({
      userId: input.userId,
      firstName: input.firstName,
      lastName: input.lastName,
      displayName: input.displayName,
      email: input.email,
      phone: input.phone,
      preferredLanguage: input.preferredLanguage,
    });

    await this.audit.record({
      orgId: input.orgId || 'global',
      actorUserId: input.userId,
      eventType: 'account.profile.updated',
      targetType: 'user',
      targetId: input.userId,
      metadata: {
        updatedFields: [
          'firstName',
          'lastName',
          ...(input.displayName ? ['displayName'] : []),
          ...(input.email ? ['email'] : []),
          ...(input.phone !== undefined ? ['phone'] : []),
          ...(input.preferredLanguage ? ['preferredLanguage'] : []),
        ],
      },
    });

    return updated;
  }

  async changePassword(input: {
    orgId: string;
    userId: string;
    currentPassword: string;
    newPassword: string;
  }): Promise<void> {
    if (!this.idp.changeUserPassword) {
      throw new HeimdallError('not_supported', 'Identity provider does not support password change', 501);
    }

    validatePasswordStrength(input.newPassword, input.currentPassword);

    await this.idp.changeUserPassword({
      userId: input.userId,
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
    });

    await this.audit.record({
      orgId: input.orgId || 'global',
      actorUserId: input.userId,
      eventType: 'account.password.changed',
      targetType: 'user',
      targetId: input.userId,
      metadata: { method: 'self_service' },
    });
  }

  async triggerPasswordReset(input: {
    orgId: string;
    targetUserId: string;
    actorUserId: string;
  }): Promise<void> {
    if (!this.idp.requestPasswordReset) {
      throw new HeimdallError('not_supported', 'Identity provider does not support password reset', 501);
    }

    await this.idp.requestPasswordReset({ userId: input.targetUserId });

    await this.audit.record({
      orgId: input.orgId || 'global',
      actorUserId: input.actorUserId,
      eventType: 'account.password_reset.requested',
      targetType: 'user',
      targetId: input.targetUserId,
      metadata: {
        selfRequested: input.actorUserId === input.targetUserId,
      },
    });
  }
}
