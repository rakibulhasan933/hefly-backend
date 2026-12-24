import { z } from 'zod';

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
  password: z.string().min(8).max(128),
  /** Honeypot field — must stay empty */
  website: z.string().max(200).optional(),
  turnstileToken: z.string().max(2048).optional(),
});
export type RegisterDto = z.infer<typeof registerSchema>;

export const verifyEmailSchema = z.object({
  token: z.string().trim().min(16).max(256),
});
export type VerifyEmailDto = z.infer<typeof verifyEmailSchema>;

export const resendVerificationSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
});
export type ResendVerificationDto = z.infer<typeof resendVerificationSchema>;

export const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(128),
});
export type LoginDto = z.infer<typeof loginSchema>;

export const refreshTokenSchema = z.object({
  refreshToken: z.string().trim().min(16).max(512),
});
export type RefreshTokenDto = z.infer<typeof refreshTokenSchema>;

export const logoutSchema = z.object({
  refreshToken: z.string().trim().min(16).max(512).optional(),
});
export type LogoutDto = z.infer<typeof logoutSchema>;

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
});
export type ForgotPasswordDto = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(16).max(256),
  password: z.string().min(8).max(128),
});
export type ResetPasswordDto = z.infer<typeof resetPasswordSchema>;

export const adminPasswordPolicy = z
  .string()
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password must be 128 characters or fewer.')
  .regex(/[A-Za-z]/, 'Password must include at least one letter.')
  .regex(/\d/, 'Password must include at least one number.');

export const adminForgotPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .email('Enter a valid email address.')
    .max(254)
    .transform((v) => v.toLowerCase()),
});
export type AdminForgotPasswordDto = z.infer<typeof adminForgotPasswordSchema>;

export const adminResetPasswordVerifyQuerySchema = z.object({
  token: z.string().trim().min(16).max(256),
});
export type AdminResetPasswordVerifyQueryDto = z.infer<
  typeof adminResetPasswordVerifyQuerySchema
>;

export const adminResetPasswordSchema = z
  .object({
    token: z.string().trim().min(16).max(256),
    newPassword: adminPasswordPolicy,
    confirmPassword: z.string().min(1).max(128),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: 'New password and confirmation do not match.',
    path: ['confirmPassword'],
  });
export type AdminResetPasswordDto = z.infer<typeof adminResetPasswordSchema>;

export const adminChangePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.').max(128),
    newPassword: adminPasswordPolicy,
    confirmPassword: z.string().min(1).max(128),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: 'New password and confirmation do not match.',
    path: ['confirmPassword'],
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    message: 'New password must be different from your current password.',
    path: ['newPassword'],
  });
export type AdminChangePasswordDto = z.infer<typeof adminChangePasswordSchema>;
