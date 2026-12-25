import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

export interface Infrastructure {
  importDbUrl: string;
  transactionDbUrl: string;
  rabbitmqUrl: string;
  s3Endpoint: string;
  stop(): Promise<void>;
}

/**
 * Starts PostgreSQL, RabbitMQ and MinIO in containers, with the images used by docker-compose.
 *
 * Without Docker, point the tests at running servers instead: TEST_POSTGRES_URL (a superuser),
 * TEST_RABBITMQ_URL (use a virtual host of its own) and TEST_S3_ENDPOINT.
 */
export async function startInfrastructure(): Promise<Infrastructure> {
  const { TEST_POSTGRES_URL, TEST_RABBITMQ_URL, TEST_S3_ENDPOINT } = process.env;
  const containers: StartedTestContainer[] = [];
  let postgresUrl = TEST_POSTGRES_URL;
  let rabbitmqUrl = TEST_RABBITMQ_URL;
  let s3Endpoint = TEST_S3_ENDPOINT;

  if (!postgresUrl || !rabbitmqUrl || !s3Endpoint) {
    const [postgres, rabbitmq, minio] = await Promise.all([
      new GenericContainer('postgres:16-alpine')
        .withEnvironment({ POSTGRES_PASSWORD: 'postgres' })
        .withExposedPorts(5432)
        .withWaitStrategy(Wait.forLogMessage(/ready to accept connections/, 2))
        .start(),
      new GenericContainer('rabbitmq:3.13-management-alpine')
        .withExposedPorts(5672)
        .withWaitStrategy(Wait.forLogMessage(/Server startup complete/))
        .start(),
      new GenericContainer('pgsty/minio:RELEASE.2026-06-18T00-00-00Z')
        .withCommand(['server', '/data'])
        .withExposedPorts(9000)
        .withWaitStrategy(Wait.forHttp('/minio/health/ready', 9000))
        .start(),
    ]);
    containers.push(postgres, rabbitmq, minio);
    const address = (container: StartedTestContainer, port: number) =>
      `${container.getHost()}:${container.getMappedPort(port)}`;
    postgresUrl = `postgres://postgres:postgres@${address(postgres, 5432)}/postgres`;
    rabbitmqUrl = `amqp://guest:guest@${address(rabbitmq, 5672)}`;
    s3Endpoint = `http://${address(minio, 9000)}`;
  }

  // A fresh pair of databases per run keeps runs independent of each other.
  const suffix = randomBytes(4).toString('hex');
  const admin = new Client({ connectionString: postgresUrl });
  await admin.connect();
  const createDatabase = async (name: string) => {
    await admin.query(`CREATE DATABASE ${name}`);
    return Object.assign(new URL(postgresUrl), { pathname: `/${name}` }).toString();
  };
  const importDbUrl = await createDatabase(`it_import_${suffix}`);
  const transactionDbUrl = await createDatabase(`it_transaction_${suffix}`);

  return {
    importDbUrl,
    transactionDbUrl,
    rabbitmqUrl,
    s3Endpoint,
    async stop() {
      await admin.query(`DROP DATABASE it_import_${suffix} WITH (FORCE)`);
      await admin.query(`DROP DATABASE it_transaction_${suffix} WITH (FORCE)`);
      await admin.end();
      await Promise.all(containers.map((container) => container.stop()));
    },
  };
}
