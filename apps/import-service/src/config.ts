import 'dotenv/config';
import { z } from 'zod';

const apiClientSchema = z.object({
  clientId: z.string().min(1),
  /** `<salt hex>:<scrypt hash hex>`, see scripts/hash-secret.mjs */
  secretHash: z.string().regex(/^[0-9a-f]+:[0-9a-f]+$/),
  scopes: z.array(z.string()),
});
export type ApiClient = z.infer<typeof apiClientSchema>;

const schema = z.object({
  IMPORT_SERVICE_PORT: z.coerce.number().default(3000),
  IMPORT_DB_URL: z.string(),
  RABBITMQ_URL: z.string(),
  S3_ENDPOINT: z.string(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string(),
  S3_ACCESS_KEY: z.string(),
  S3_SECRET_KEY: z.string(),
  JWT_SECRET: z.string().min(32),
  JWT_TTL_SECONDS: z.coerce.number().default(3600),
  API_CLIENTS: z
    .string()
    .transform((value) => JSON.parse(value) as unknown)
    .pipe(z.array(apiClientSchema)),
  MAX_UPLOAD_BYTES: z.coerce.number().default(500 * 1024 * 1024),
  TRANSACTION_SERVICE_URL: z.string(),
  INTERNAL_API_KEY: z.string().min(32),
});

/** Fails at start-up when a variable is missing, instead of at the first request. */
export const config = schema.parse(process.env);
