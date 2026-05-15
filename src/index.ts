#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { zodToJsonSchema } from "zod-to-json-schema";
import {
  compareQueryResults,
  compareSchema,
  connect,
  createQueryFile,
  describeDatabase,
  describeTable,
  disconnect,
  executeMutation,
  listConnections,
  listTables,
  manager,
  prepareMutation,
  query,
  schemas,
  suggestQuery,
} from "./tools.js";

const server = new Server(
  { name: "mcp-sql-server", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

const tools = [
  { name: "sql_connect", description: "Create one SQL Server connection. Max two active connections. Defaults to read_only.", schema: schemas.connect },
  { name: "sql_disconnect", description: "Close an active SQL Server connection by alias.", schema: schemas.alias },
  { name: "sql_list_connections", description: "List active connections without secrets.", schema: undefined },
  { name: "sql_list_tables", description: "List database tables and views.", schema: schemas.alias },
  { name: "sql_describe_database", description: "Describe database tables, views, and columns.", schema: schemas.alias },
  { name: "sql_describe_table", description: "Describe one table columns and basic metadata.", schema: schemas.table },
  { name: "sql_query", description: "Execute a read-only SELECT or WITH ... SELECT query with a default TOP limit.", schema: schemas.query },
  { name: "sql_compare_schema", description: "Compare schemas between two active connections.", schema: schemas.compareSchema },
  { name: "sql_compare_query_results", description: "Run one read-only query in two connections and compare results.", schema: schemas.compareQuery },
  { name: "sql_suggest_query", description: "Create a suggested query template from a user request. Does not execute.", schema: schemas.suggestQuery },
  { name: "sql_create_query_file", description: "Write a .sql file with a suggested or prepared query. Allowed in read_only mode.", schema: schemas.createQueryFile },
  { name: "sql_prepare_mutation", description: "Assess a mutation query and explain whether it can be executed. Does not execute.", schema: schemas.prepareMutation },
  { name: "sql_execute_mutation", description: "Execute a mutation only in write_enabled mode with explicit confirmation.", schema: schemas.executeMutation },
] as const;

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.schema ? zodToJsonSchema(tool.schema) : { type: "object", properties: {} },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const args = request.params.arguments ?? {};
    const result = await callTool(request.params.name, args);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (error) {
    return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
  }
});

process.on("SIGINT", async () => {
  await manager.disconnectAll();
  process.exit(0);
});

const transport = new StdioServerTransport();
await server.connect(transport);

async function callTool(name: string, args: unknown) {
  switch (name) {
    case "sql_connect": return connect(schemas.connect.parse(args));
    case "sql_disconnect": return disconnect(schemas.alias.parse(args));
    case "sql_list_connections": return listConnections();
    case "sql_list_tables": return listTables(schemas.alias.parse(args));
    case "sql_describe_database": return describeDatabase(schemas.alias.parse(args));
    case "sql_describe_table": return describeTable(schemas.table.parse(args));
    case "sql_query": return query(schemas.query.parse(args));
    case "sql_compare_schema": return compareSchema(schemas.compareSchema.parse(args));
    case "sql_compare_query_results": return compareQueryResults(schemas.compareQuery.parse(args));
    case "sql_suggest_query": return suggestQuery(schemas.suggestQuery.parse(args));
    case "sql_create_query_file": return createQueryFile(schemas.createQueryFile.parse(args));
    case "sql_prepare_mutation": return prepareMutation(schemas.prepareMutation.parse(args));
    case "sql_execute_mutation": return executeMutation(schemas.executeMutation.parse(args));
    default: throw new Error(`Unknown tool: ${name}`);
  }
}
