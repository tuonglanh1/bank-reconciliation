// Usage: node scripts/hash-secret.mjs <secret>   -> value for "secretHash" in API_CLIENTS
import { randomBytes, scryptSync } from 'node:crypto';

const secret = process.argv[2];
if (!secret) throw new Error('Usage: node scripts/hash-secret.mjs <secret>');
const salt = randomBytes(16);
console.log(`${salt.toString('hex')}:${scryptSync(secret, salt, 32).toString('hex')}`);
