import { scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { ApiClient } from '../config';

const scryptAsync = promisify<string, Buffer, number, Buffer>(scrypt);
const DUMMY_HASH = `${'00'.repeat(16)}:${'00'.repeat(32)}`;

export class ApiClientRegistry {
  private readonly clients: Map<string, ApiClient>;

  constructor(clients: ApiClient[]) {
    this.clients = new Map(clients.map((client) => [client.clientId, client]));
  }

  async authenticate(clientId: string, secret: string): Promise<ApiClient | null> {
    const client = this.clients.get(clientId);
    // Hash even for unknown clients, so response time does not reveal which IDs exist.
    const [salt, expected] = (client?.secretHash ?? DUMMY_HASH)
      .split(':')
      .map((part) => Buffer.from(part, 'hex'));
    const actual = await scryptAsync(secret, salt, expected.length);
    return timingSafeEqual(actual, expected) && client ? client : null;
  }
}
