import { describe, expect, it } from "vitest";
import { assessQuery, assertReadQuery, hasExplicitConfirmation } from "./query-guard.js";

describe("query guard", () => {
  it("allows select queries", () => {
    expect(() => assertReadQuery("SELECT * FROM dbo.Clientes")).not.toThrow();
  });

  it("allows cte select queries", () => {
    expect(() => assertReadQuery("WITH cte AS (SELECT 1 AS id) SELECT * FROM cte")).not.toThrow();
  });

  it("blocks mutation queries as read", () => {
    expect(() => assertReadQuery("UPDATE dbo.Clientes SET Nombre = 'A' WHERE Id = 1")).toThrow();
  });

  it("blocks select into", () => {
    expect(assessQuery("SELECT * INTO dbo.Copia FROM dbo.Clientes").kind).toBe("mutation");
  });

  it("blocks hard destructive statements", () => {
    expect(assessQuery("DROP TABLE dbo.Clientes").kind).toBe("blocked");
  });

  it("detects explicit confirmation", () => {
    expect(hasExplicitConfirmation("por favor ejecuta")).toBe(true);
    expect(hasExplicitConfirmation("solo prepara")).toBe(false);
  });
});
