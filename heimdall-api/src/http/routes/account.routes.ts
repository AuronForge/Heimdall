import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AccountService } from '../../modules/account/application/account.service.js';
import { ForbiddenError, ValidationError } from '../../shared/errors.js';
import { authenticateRequest, type TokenVerifier } from '../auth-context.js';

const updateProfileSchema = z.object({
  first_name: z.string().min(1).max(80),
  last_name: z.string().min(1).max(80),
  display_name: z.string().min(1).max(120).optional(),
  email: z.string().email().optional(),
  phone: z.string().max(32).nullable().optional(),
  preferred_language: z.string().min(2).max(10).optional(),
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(8).max(128),
});

function parseBody<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid request payload', parsed.error.flatten());
  }
  return parsed.data;
}

export function registerAccountRoutes(
  app: FastifyInstance,
  accountService: AccountService,
  verifyToken: TokenVerifier
) {
  app.get(
    '/v1/account/me',
    {
      schema: {
        tags: ['Account'],
        summary: 'Obtém dados cadastrais do usuário autenticado',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      return accountService.getProfile(ctx.userId);
    }
  );

  app.put(
    '/v1/account/me',
    {
      schema: {
        tags: ['Account'],
        summary: 'Atualiza dados cadastrais do usuário autenticado no Zitadel',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      const body = parseBody(updateProfileSchema, request.body);

      return accountService.updateProfile({
        orgId: ctx.orgId,
        userId: ctx.userId,
        firstName: body.first_name,
        lastName: body.last_name,
        displayName: body.display_name,
        email: body.email,
        phone: body.phone,
        preferredLanguage: body.preferred_language,
      });
    }
  );

  app.post(
    '/v1/account/me/password',
    {
      schema: {
        tags: ['Account'],
        summary: 'Troca a senha do usuário autenticado (validando política de força)',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      const body = parseBody(changePasswordSchema, request.body);

      await accountService.changePassword({
        orgId: ctx.orgId,
        userId: ctx.userId,
        currentPassword: body.current_password,
        newPassword: body.new_password,
      });

      return reply.status(204).send();
    }
  );

  app.post(
    '/v1/account/users/:userId/password-reset',
    {
      schema: {
        tags: ['Account'],
        summary: 'Dispara e-mail de redefinição de senha (próprio usuário ou admin/owner)',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      const { userId } = request.params as { userId: string };
      const isSelf = ctx.userId === userId;
      const isAdmin = ['platform:super_admin', 'org:owner', 'org:admin'].some((r) =>
        ctx.roles.includes(r)
      );

      if (!isSelf && !isAdmin) {
        throw new ForbiddenError('Only the user or an organization admin can trigger password reset');
      }

      await accountService.triggerPasswordReset({
        orgId: ctx.orgId,
        targetUserId: userId,
        actorUserId: ctx.userId,
      });

      return reply.status(202).send({ status: 'reset_email_dispatched', userId });
    }
  );
}
