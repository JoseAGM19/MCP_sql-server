import sql from "mssql";
import { config } from "./config.js";

export type ConnectionMode = "read_only" | "write_enabled";
export type Environment = "dev" | "test" | "staging" | "prod";

export interface ConnectInput {
  alias: string;
  server: string;
  user: string;
  password: string;
  database: string;
  mode?: ConnectionMode;
  environment?: Environment;
  port?: number;
  trustServerCertificate?: boolean;
  encrypt?: boolean;
}

export interface ConnectionInfo {
  alias: string;
  server: string;
  database: string;
  user: string;
  mode: ConnectionMode;
  environment: Environment;
  connectedAt: string;
}

interface ManagedConnection extends ConnectionInfo {
  pool: sql.ConnectionPool;
}

export class ConnectionManager {
  private readonly connections = new Map<string, ManagedConnection>();

  async connect(input: ConnectInput): Promise<ConnectionInfo> {
    const alias = input.alias.trim();
    if (!alias) throw new Error("Connection alias is required.");
    if (this.connections.has(alias)) throw new Error(`Connection '${alias}' already exists.`);
    if (this.connections.size >= config.maxConnections) {
      throw new Error(`Maximum active connections reached (${config.maxConnections}). Disconnect one first.`);
    }

    const pool = new sql.ConnectionPool({
      server: input.server,
      user: input.user,
      password: input.password,
      database: input.database,
      port: input.port,
      requestTimeout: config.queryTimeoutSeconds * 1000,
      connectionTimeout: config.queryTimeoutSeconds * 1000,
      options: {
        encrypt: input.encrypt ?? true,
        trustServerCertificate: input.trustServerCertificate ?? true,
      },
    });

    await pool.connect();

    const info: ConnectionInfo = {
      alias,
      server: input.server,
      database: input.database,
      user: input.user,
      mode: input.mode ?? "read_only",
      environment: input.environment ?? "dev",
      connectedAt: new Date().toISOString(),
    };

    this.connections.set(alias, { ...info, pool });
    return info;
  }

  list(): ConnectionInfo[] {
    return [...this.connections.values()].map(({ pool: _pool, ...info }) => info);
  }

  get(alias: string): ManagedConnection {
    const connection = this.connections.get(alias);
    if (!connection) throw new Error(`Connection '${alias}' not found.`);
    return connection;
  }

  async disconnect(alias: string): Promise<void> {
    const connection = this.get(alias);
    await connection.pool.close();
    this.connections.delete(alias);
  }

  async disconnectAll(): Promise<void> {
    await Promise.all([...this.connections.keys()].map((alias) => this.disconnect(alias).catch(() => undefined)));
  }
}
