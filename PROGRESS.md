# Progress

- 2026-12-22: Removed the CommonJS `@nestjs/throttler` integration that called `require('@nestjs/common')` from a Nest 12 ESM app; replaced it with the in-repo throttling decorators/guard, pinned Express type-family alignment, and made Vercel build/install the Nest output with dev types available.
