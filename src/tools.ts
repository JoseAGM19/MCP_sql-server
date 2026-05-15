import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sql from "mssql";
import { z } from "zod";
import { config } from "./config.js";
import { ConnectionManager } from "./connection-manager.js";
import { assessQuery, assertExecutableMutation, assertReadQuery } from "./query-guard.js";

export const manager = new ConnectionManager();

export const schemas = {
  connect: z.object({
    alias: z.string().min(1),
    server: z.string().min(1),
    user: z.string().min(1),
    password: z.string().min(1),
    database: z.string().min(1),
    mode: z.enum(["read_only", "write_enabled"]).default("read_only"),
    environment: z.enum(["dev", "test", "staging", "prod"]).default("dev"),
    port: z.number().int().positive().optional(),
    trustServerCertificate: z.boolean().default(true),
    encrypt: z.boolean().default(true),
  }),
  alias: z.object({ alias: z.string().min(1) }),
  query: z.object({ alias: z.string().min(1), query: z.string().min(1), maxRows: z.number().int().positive().optional() }),
  table: z.object({ alias: z.string().min(1), schema: z.string().default("dbo"), table: z.string().min(1) }),
  compareSchema: z.object({ leftAlias: z.string().min(1), rightAlias: z.string().min(1) }),
  compareQuery: z.object({ leftAlias: z.string().min(1), rightAlias: z.string().min(1), query: z.string().min(1), keyColumns: z.array(z.string()).default([]) }),
  suggestQuery: z.object({ request: z.string().min(1), table: z.string().optional(), context: z.string().optional(), allowMutation: z.boolean().default(false) }),
  createQueryFile: z.object({ fileName: z.string().optional(), query: z.string().min(1), description: z.string().optional() }),
  prepareMutation: z.object({ alias: z.string().min(1), query: z.string().min(1) }),
  executeMutation: z.object({ alias: z.string().min(1), query: z.string().min(1), confirmation: z.string().min(1) }),
};

export async function connect(input: z.infer<typeof schemas.connect>) {
  return manager.connect(input);
}

export function listConnections() {
  return manager.list();
}

export async function disconnect(input: z.infer<typeof schemas.alias>) {
  await manager.disconnect(input.alias);
  return { disconnected: input.alias };
}

export async function listTables(input: z.infer<typeof schemas.alias>) {
  const connection = manager.get(input.alias);
  const result = await connection.pool.request().query(`
    SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS [table], TABLE_TYPE AS [type]
    FROM INFORMATION_SCHEMA.TABLES
    ORDER BY TABLE_SCHEMA, TABLE_NAME
  `);
  return result.recordset;
}

export async function describeDatabase(input: z.infer<typeof schemas.alias>) {
  const connection = manager.get(input.alias);
  const result = await connection.pool.request().query(`
    SELECT c.TABLE_SCHEMA AS [schema], c.TABLE_NAME AS [table], c.COLUMN_NAME AS [column],
           c.DATA_TYPE AS [type], c.IS_NULLABLE AS [nullable], c.CHARACTER_MAXIMUM_LENGTH AS [maxLength]
    FROM INFORMATION_SCHEMA.COLUMNS c
    INNER JOIN INFORMATION_SCHEMA.TABLES t
      ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME
    WHERE t.TABLE_TYPE IN ('BASE TABLE', 'VIEW')
    ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION
  `);
  return result.recordset;
}

export async function describeTable(input: z.infer<typeof schemas.table>) {
  const connection = manager.get(input.alias);
  const request = connection.pool.request();
  request.input("schema", sql.NVarChar, input.schema);
  request.input("table", sql.NVarChar, input.table);
  const result = await request.query(`
    SELECT c.COLUMN_NAME AS [column], c.DATA_TYPE AS [type], c.IS_NULLABLE AS [nullable],
           c.CHARACTER_MAXIMUM_LENGTH AS [maxLength], c.NUMERIC_PRECISION AS [precision],
           c.NUMERIC_SCALE AS [scale], COLUMNPROPERTY(OBJECT_ID(c.TABLE_SCHEMA + '.' + c.TABLE_NAME), c.COLUMN_NAME, 'IsIdentity') AS [isIdentity]
    FROM INFORMATION_SCHEMA.COLUMNS c
    WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @table
    ORDER BY c.ORDINAL_POSITION
  `);
  return result.recordset;
}

export async function query(input: z.infer<typeof schemas.query>) {
  assertReadQuery(input.query);
  const connection = manager.get(input.alias);
  const limitedQuery = applyDefaultLimit(input.query, input.maxRows ?? config.maxRows);
  const result = await connection.pool.request().query(limitedQuery);
  return { rows: result.recordset, rowsAffected: result.rowsAffected, executedQuery: limitedQuery };
}

export async function compareSchema(input: z.infer<typeof schemas.compareSchema>) {
  const [left, right] = await Promise.all([
    describeDatabase({ alias: input.leftAlias }),
    describeDatabase({ alias: input.rightAlias }),
  ]);
  const leftKeys = new Set(left.map(columnKey));
  const rightKeys = new Set(right.map(columnKey));
  return {
    onlyInLeft: [...leftKeys].filter((key) => !rightKeys.has(key)),
    onlyInRight: [...rightKeys].filter((key) => !leftKeys.has(key)),
  };
}

export async function compareQueryResults(input: z.infer<typeof schemas.compareQuery>) {
  const [left, right] = await Promise.all([
    query({ alias: input.leftAlias, query: input.query }),
    query({ alias: input.rightAlias, query: input.query }),
  ]);
  const leftRows = left.rows.map((row) => stableStringify(input.keyColumns.length ? pick(row, input.keyColumns) : row));
  const rightRows = right.rows.map((row) => stableStringify(input.keyColumns.length ? pick(row, input.keyColumns) : row));
  const rightSet = new Set(rightRows);
  const leftSet = new Set(leftRows);
  return {
    leftCount: left.rows.length,
    rightCount: right.rows.length,
    onlyInLeft: leftRows.filter((row) => !rightSet.has(row)),
    onlyInRight: rightRows.filter((row) => !leftSet.has(row)),
  };
}

export function suggestQuery(input: z.infer<typeof schemas.suggestQuery>) {
  const target = input.table ? ` sobre ${input.table}` : "";
  const mode = input.allowMutation ? "Puede ser una query de cambio, pero debe revisarse antes de ejecutar." : "Debe ser solo lectura.";
  return {
    guidance: `${mode} Solicitud: ${input.request}${target}. Contexto: ${input.context ?? "no provisto"}`,
    template: input.allowMutation
      ? "-- Revisa filtros y ejecuta primero un SELECT equivalente.\nBEGIN TRANSACTION;\n-- UPDATE dbo.Tabla SET columna = valor WHERE condicion;\n-- COMMIT;"
      : "SELECT TOP (100) *\nFROM dbo.Tabla\nWHERE 1 = 1;",
  };
}

export async function createQueryFile(input: z.infer<typeof schemas.createQueryFile>) {
  const dir = path.resolve(process.cwd(), config.generatedQueriesDir);
  await mkdir(dir, { recursive: true });
  const fileName = sanitizeFileName(input.fileName ?? `${timestamp()}_query.sql`);
  const filePath = path.join(dir, fileName.endsWith(".sql") ? fileName : `${fileName}.sql`);
  const content = `${input.description ? `-- ${input.description}\n` : ""}${input.query.trim()}\n`;
  await writeFile(filePath, content, "utf8");
  return { filePath };
}

export function prepareMutation(input: z.infer<typeof schemas.prepareMutation>) {
  const connection = manager.get(input.alias);
  const assessment = assessQuery(input.query);
  if (connection.mode === "read_only") {
    return { executable: false, reason: "Connection is read_only. A .sql file can be generated, but changes cannot be executed.", assessment };
  }
  return { executable: assessment.kind === "mutation", assessment, requiredConfirmation: ["realiza los cambios", "hazlo", "ejecuta"] };
}

export async function executeMutation(input: z.infer<typeof schemas.executeMutation>) {
  const connection = manager.get(input.alias);
  if (connection.mode !== "write_enabled") throw new Error("Connection is read_only. Reconnect with write_enabled to execute changes.");
  if (connection.environment === "prod" && !input.confirmation.toLowerCase().includes("prod")) {
    throw new Error("Production changes require confirmation text to include 'prod'.");
  }
  assertExecutableMutation(input.query, input.confirmation);
  const transaction = new sql.Transaction(connection.pool);
  await transaction.begin();
  try {
    const request = new sql.Request(transaction);
    const result = await request.query(input.query);
    await transaction.commit();
    return { committed: true, rowsAffected: result.rowsAffected };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

function applyDefaultLimit(queryText: string, maxRows: number): string {
  const trimmed = queryText.trim();
  if (!/^select\b/i.test(trimmed) || /^select\s+top\s*\(/i.test(trimmed) || /\boffset\b|\bfetch\b/i.test(trimmed)) return trimmed;
  return trimmed.replace(/^select\b/i, `SELECT TOP (${maxRows})`);
}

function columnKey(row: Record<string, unknown>) {
  return `${row.schema}.${row.table}.${row.column}:${row.type}:${row.nullable}:${row.maxLength ?? ""}`;
}

function pick(row: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((key) => [key, row[key]]));
}

function stableStringify(value: unknown) {
  return JSON.stringify(value, Object.keys(value as Record<string, unknown>).sort());
}

function sanitizeFileName(fileName: string) {
  return fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}
