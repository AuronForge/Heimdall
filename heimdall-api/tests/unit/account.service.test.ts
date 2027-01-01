import { describe, expect, it } from 'vitest';
import { AccountService } from '../../src/modules/account/application/account.service.js';
import type { AuditEventInput, AuditLogPort } from '../../src/modules/audit/ports/audit-log.port.js';
import type {
  IdentityProviderPort,
  UpdateUserProfileInput,
  UserProfileRecord,
} from '../../src/modules/workspaces/ports/identity-provider.port.js';
import { ValidationError } from '../../src/shared/errors.js';

class FakeAccountIdp implements IdentityProviderPort {
  public profile: UserProfileRecord = {
    userId: 'user_42',
    firstName: 'Eduardo',
    lastName: 'AuronForge',
    displayName: 'Eduardo AuronForge',
    email: 'eduardo@auronforge.ai',
    phone: '+5511999990000',
    preferredLanguage: 'pt-BR',
  };
  public passwordChanges = 0;
  public resetDispatches: string[] = [];

  async createOrganization() {
    return { orgId: 'org_1' };
  }
  async syncProjectGrant() {}
  async getUserProfile() {
    return this.profile;
  }
  async updateUserProfile(input: UpdateUserProfileInput): Promise<UserProfileRecord> {
    this.profile = {
      userId: input.userId,
      firstName: input.firstName,
      lastName: input.lastName,
      displayName: input.displayName ?? `${input.firstName} ${input.lastName}`,
      email: input.email ?? this.profile.email,
      phone: input.phone ?? this.profile.phone,
      preferredLanguage: input.preferredLanguage ?? this.profile.preferredLanguage,
    };
    return this.profile;
  }
  async changeUserPassword() {
    this.passwordChanges += 1;
  }
  async requestPasswordReset(input: { userId: string }) {
    this.resetDispatches.push(input.userId);
  }
}

class MemoryAudit implements AuditLogPort {
  public events: AuditEventInput[] = [];
  async record(e: AuditEventInput) {
    this.events.push(e);
  }
}

describe('AccountService (Alterações Cadastrais & Troca de Senha)', () => {
  it('atualiza dados cadastrais e registra auditoria sem expor dados sensíveis', async () => {
    const idp = new FakeAccountIdp();
    const audit = new MemoryAudit();
    const service = new AccountService(idp, audit);

    const updated = await service.updateProfile({
      orgId: 'org_auronforge',
      userId: 'user_42',
      firstName: 'Eduardo',
      lastName: 'Silva',
      displayName: 'Eduardo Silva',
      phone: '+5511988887777',
      preferredLanguage: 'pt-BR',
    });

    expect(updated.lastName).toBe('Silva');
    expect(updated.phone).toBe('+5511988887777');
    expect(audit.events[0]?.eventType).toBe('account.profile.updated');
  });

  it('valida força de senha, rejeita senha fraca/igual e realiza troca + reset auditado', async () => {
    const idp = new FakeAccountIdp();
    const audit = new MemoryAudit();
    const service = new AccountService(idp, audit);

    await expect(
      service.changePassword({
        orgId: 'org_auronforge',
        userId: 'user_42',
        currentPassword: 'OldPassword1!',
        newPassword: 'fraca',
      })
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      service.changePassword({
        orgId: 'org_auronforge',
        userId: 'user_42',
        currentPassword: 'SamePassword1!',
        newPassword: 'SamePassword1!',
      })
    ).rejects.toBeInstanceOf(ValidationError);

    await service.changePassword({
      orgId: 'org_auronforge',
      userId: 'user_42',
      currentPassword: 'OldPassword1!',
      newPassword: 'NewStrongPass2027!',
    });
    expect(idp.passwordChanges).toBe(1);
    expect(audit.events.some((e) => e.eventType === 'account.password.changed')).toBe(true);

    await service.triggerPasswordReset({
      orgId: 'org_auronforge',
      targetUserId: 'user_99',
      actorUserId: 'user_42',
    });
    expect(idp.resetDispatches).toEqual(['user_99']);
    expect(audit.events.some((e) => e.eventType === 'account.password_reset.requested')).toBe(true);
  });
});
