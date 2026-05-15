export type QueryKind = "read" | "mutation" | "blocked";

export interface QueryAssessment {
  kind: QueryKind;
  allowedAsRead: boolean;
  requiresConfirmation: boolean;
  reasons: string[];
  normalized: string;
}

const blockedKeywords = [
  "alter",
  "backup",
  "bulk",
  "create",
  "dbcc",
  "deny",
  "drop",
  "execute",
  "exec",
  "grant",
  "insert",
  "merge",
  "restore",
  "revoke",
  "truncate",
  "update",
  "delete",
];

const hardBlockedKeywords = ["drop", "truncate", "alter database", "restore", "backup"];
const confirmationPhrases = ["realiza los cambios", "hazlo", "ejecuta"];

export function assessQuery(query: string): QueryAssessment {
  const normalized = normalizeSql(query);
  const reasons: string[] = [];

  if (!normalized) {
    return { kind: "blocked", allowedAsRead: false, requiresConfirmation: false, reasons: ["Query is empty."], normalized };
  }

  for (const keyword of hardBlockedKeywords) {
    if (containsKeyword(normalized, keyword)) reasons.push(`Hard-blocked keyword detected: ${keyword}.`);
  }

  const mutatingKeyword = blockedKeywords.find((keyword) => containsKeyword(normalized, keyword));
  const isSelectInto = /\bselect\b[\s\S]+\binto\b/.test(normalized);
  if (isSelectInto) reasons.push("SELECT INTO creates a table and is not read-only.");

  const startsAsRead = /^(select|with)\b/.test(normalized);
  const kind: QueryKind = reasons.some((reason) => reason.startsWith("Hard-blocked"))
    ? "blocked"
    : mutatingKeyword || isSelectInto
      ? "mutation"
      : startsAsRead
        ? "read"
        : "blocked";

  if (kind === "blocked" && reasons.length === 0) reasons.push("Only SELECT or WITH ... SELECT queries are allowed as read operations.");
  if (mutatingKeyword) reasons.push(`Mutation keyword detected: ${mutatingKeyword}.`);
  if (kind === "mutation" && hasUnsafeMutationShape(normalized)) {
    reasons.push("Mutation appears to be broad or destructive, for example UPDATE/DELETE without WHERE.");
  }

  return {
    kind,
    allowedAsRead: kind === "read",
    requiresConfirmation: kind === "mutation",
    reasons,
    normalized,
  };
}

export function hasExplicitConfirmation(value: string | undefined): boolean {
  const normalized = normalizePlainText(value ?? "");
  return confirmationPhrases.some((phrase) => normalized.includes(phrase));
}

export function assertReadQuery(query: string): void {
  const assessment = assessQuery(query);
  if (!assessment.allowedAsRead) {
    throw new Error(`Query is not allowed as read-only. ${assessment.reasons.join(" ")}`);
  }
}

export function assertExecutableMutation(query: string, confirmation: string | undefined): void {
  const assessment = assessQuery(query);
  if (assessment.kind === "blocked") throw new Error(`Query is blocked. ${assessment.reasons.join(" ")}`);
  if (assessment.kind !== "mutation") throw new Error("Only mutation queries should use the mutation executor.");
  if (assessment.reasons.some((reason) => reason.includes("broad or destructive"))) {
    throw new Error(`Refusing unsafe mutation. ${assessment.reasons.join(" ")}`);
  }
  if (!hasExplicitConfirmation(confirmation)) {
    throw new Error("Explicit confirmation is required: 'realiza los cambios', 'hazlo', or 'ejecuta'.");
  }
}

function hasUnsafeMutationShape(normalized: string): boolean {
  return /\bupdate\b[\s\S]+\bset\b/.test(normalized) && !/\bwhere\b/.test(normalized)
    || /\bdelete\s+from\b/.test(normalized) && !/\bwhere\b/.test(normalized);
}

function containsKeyword(normalized: string, keyword: string): boolean {
  const pattern = new RegExp(`\\b${keyword.replace(/\s+/g, "\\s+")}\\b`, "i");
  return pattern.test(normalized);
}

function normalizeSql(query: string): string {
  return query
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--.*$/gm, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function normalizePlainText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
