import { z } from 'zod';

const postgresUrlSchema = z
  .string()
  .trim()
  .refine(
    (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
    'Must be a valid PostgreSQL connection URL',
  );

const optionalNonEmptyString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().min(1).optional(),
);

const optionalUrl = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().url().optional(),
);

const booleanString = z.preprocess((v) => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const lower = v.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0' || lower === '') return false;
  }
  return v;
}, z.boolean());

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),

    DATABASE_URL: postgresUrlSchema,
    DIRECT_URL: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      postgresUrlSchema.optional(),
    ),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(10).default(5),
    DB_PREPARE: booleanString.optional(),

    CORS_ALLOWED_ORIGINS: z
      .string()
      .default('http://localhost:3000,http://localhost:3001,http://localhost:3002'),
    SHOP_URL: optionalUrl,
    ADMIN_URL: optionalUrl,

    JWT_ACCESS_SECRET: optionalNonEmptyString,
    JWT_REFRESH_SECRET: optionalNonEmptyString,
    JWT_ACCESS_TTL: z.string().trim().default('15m'),
    JWT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    IP_HASH_SALT: optionalNonEmptyString,
    FORM_TOKEN_SECRET: optionalNonEmptyString,
    SHOP_PROXY_SHARED_SECRET: optionalNonEmptyString,

    TURNSTILE_ENABLED: booleanString.default(false),
    TURNSTILE_SECRET_KEY: optionalNonEmptyString,
    CHECKOUT_MIN_AGE_BYPASS: booleanString.default(false),

    STORAGE_PROVIDER: z
      .enum(['uploadthing', 'supabase', 'r2'])
      .default('uploadthing'),
    UPLOADTHING_TOKEN: optionalNonEmptyString,
    SUPABASE_URL: optionalUrl,
    SUPABASE_SERVICE_ROLE_KEY: optionalNonEmptyString,
    SUPABASE_STORAGE_BUCKET: z.string().trim().default('hefly-media'),
    R2_ACCOUNT_ID: optionalNonEmptyString,
    R2_ACCESS_KEY_ID: optionalNonEmptyString,
    R2_SECRET_ACCESS_KEY: optionalNonEmptyString,
    R2_BUCKET: optionalNonEmptyString,
    R2_PUBLIC_URL: optionalUrl,

    COURIER_PROVIDER: z.enum(['steadfast', 'pathao', 'redx']).default('steadfast'),
    STEADFAST_API_KEY: optionalNonEmptyString,
    STEADFAST_SECRET_KEY: optionalNonEmptyString,
    STEADFAST_BASE_URL: z.string().trim().url().default('https://portal.packzy.com/api/v1'),
    STEADFAST_WEBHOOK_SECRET: optionalNonEmptyString,

    SMTP_HOST: optionalNonEmptyString,
    SMTP_PORT: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.coerce.number().int().min(1).max(65535).optional(),
    ),
    SMTP_USER: optionalNonEmptyString,
    SMTP_PASS: optionalNonEmptyString,
    SMTP_FROM: optionalNonEmptyString,

    OBSERVE_APP_KEY: optionalNonEmptyString,
    OBSERVE_APP_SECRET: optionalNonEmptyString,

    AI_GATEWAY_API_KEY: optionalNonEmptyString,
    AI_MODEL: z
      .string()
      .trim()
      .min(1)
      .default('nvidia/nemotron-3.5-lightning-free'),
    AI_GATEWAY_BASE_URL: optionalUrl,
    AI_PROVIDER: z.enum(['google', 'openai']).default('google'),
    GOOGLE_GENERATIVE_AI_API_KEY: optionalNonEmptyString,
    OPENAI_API_KEY: optionalNonEmptyString,
    ADMIN_AI_MODEL: optionalNonEmptyString,

    REVALIDATE_SECRET: optionalNonEmptyString,
    CRON_SECRET: optionalNonEmptyString,

    WHATSAPP_CLOUD_ACCESS_TOKEN: optionalNonEmptyString,
    WHATSAPP_PHONE_NUMBER_ID: optionalNonEmptyString,
    WHATSAPP_TEMPLATE_LANG: z.string().trim().min(1).default('en_US'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      const requiredProdSecrets = [
        'DIRECT_URL',
        'JWT_ACCESS_SECRET',
        'JWT_REFRESH_SECRET',
        'IP_HASH_SALT',
        'FORM_TOKEN_SECRET',
      ] as const;

      for (const key of requiredProdSecrets) {
        const value = env[key];
        if (!value || (key !== 'DIRECT_URL' && value.length < 32)) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message:
              key === 'DIRECT_URL'
                ? 'DIRECT_URL is required in production'
                : `${key} must be at least 32 characters in production`,
          });
        }
      }

      if (env.TURNSTILE_ENABLED && !env.TURNSTILE_SECRET_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['TURNSTILE_SECRET_KEY'],
          message: 'TURNSTILE_SECRET_KEY is required when TURNSTILE_ENABLED=true',
        });
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

export function validateEnv(rawEnv: Record<string, unknown>): AppEnv {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
