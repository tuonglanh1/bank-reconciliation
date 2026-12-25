import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  TRANSACTION_SERVICE_PORT: z.coerce.number().default(3001),
  TRANSACTION_DB_URL: z.string(),
  RABBITMQ_URL: z.string(),
  S3_ENDPOINT: z.string(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string(),
  S3_ACCESS_KEY: z.string(),
  S3_SECRET_KEY: z.string(),
  INTERNAL_API_KEY: z.string().min(32),
  BATCH_SIZE: z.coerce.number().int().positive().default(10_000),
});

/** Fails at start-up when a variable is missing, instead of at the first message. */
export const config = schema.parse(process.env);
