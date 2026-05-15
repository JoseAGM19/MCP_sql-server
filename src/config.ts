export const config = {
  maxConnections: readIntegerEnv("MCP_SQL_MAX_CONNECTIONS", 2),
  maxRows: readIntegerEnv("MCP_SQL_MAX_ROWS", 1000),
  queryTimeoutSeconds: readIntegerEnv("MCP_SQL_QUERY_TIMEOUT_SECONDS", 30),
  generatedQueriesDir: process.env.MCP_SQL_GENERATED_QUERIES_DIR ?? "generated-queries",
};

function readIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;

  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
