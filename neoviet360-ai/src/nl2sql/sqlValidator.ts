/**
 * PostgreSQL AST Validator & Hardener for Guarded NL2SQL.
 *
 * Uses `node-sql-parser` (PostgreSQL dialect) to guarantee:
 *  1. Exactly ONE `SELECT` statement (blocks all DML/DDL/utility/multi-statement queries).
 *  2. Every referenced table belongs to the 7 whitelisted `analytics.*` tables (CTE aliases allowed).
 *  3. Blocks sensitive PII columns (email, password_hash, phone) and dangerous PG system functions.
 *  4. Enforces `LIMIT <= maxLimit` (default 200) on the outermost query.
 */

// Load only the 300 KB PostgreSQL dialect parser instead of all 12 SQL dialects (~30 MB).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Parser } = require("node-sql-parser/build/postgresql") as {
  Parser: new () => { astify: (sql: string, opt?: { database?: string }) => unknown };
};
import {
  ALLOWED_ANALYTICS_TABLES,
  FORBIDDEN_COLUMNS,
  FORBIDDEN_SQL_FUNCTIONS,
} from "./schemaCatalog";

export interface SqlValidationResult {
  valid: boolean;
  sql?: string;
  tables: string[];
  reason?: string;
  limitApplied?: number;
}

const parser = new Parser();

const RAW_DANGEROUS_PATTERN =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|REVOKE|CREATE|COPY|EXECUTE|PREPARE|DO|CALL|LOCK|VACUUM|MERGE|SET\s+ROLE|SET\s+SESSION)\b/i;

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:sql|postgresql|postgres)?\s*([\s\S]*?)```$/i);
  return (fenced ? fenced[1] : trimmed).trim();
}

function stripTrailingSemicolon(sql: string): string {
  return sql.replace(/;\s*$/, "").trim();
}

function collectCteNames(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectCteNames(item, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj.with)) {
    for (const cte of obj.with) {
      if (cte && typeof cte === "object") {
        const nameObj = (cte as Record<string, unknown>).name;
        if (typeof nameObj === "string") {
          out.add(nameObj.toLowerCase());
        } else if (nameObj && typeof nameObj === "object") {
          const val = (nameObj as Record<string, unknown>).value;
          if (typeof val === "string") out.add(val.toLowerCase());
        }
      }
    }
  }
  for (const v of Object.values(obj)) {
    collectCteNames(v, out);
  }
}

function walkAstForSafety(
  node: unknown,
  cteNames: Set<string>,
  tablesFound: Set<string>,
  errors: string[]
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAstForSafety(item, cteNames, tablesFound, errors);
    return;
  }

  const obj = node as Record<string, unknown>;

  // Block nested non-SELECT statements
  if (typeof obj.type === "string") {
    const t = obj.type.toLowerCase();
    if (["insert", "update", "delete", "drop", "alter", "create", "replace", "truncate"].includes(t)) {
      errors.push(`Disallowed SQL statement type: ${t.toUpperCase()}`);
      return;
    }

    // Check function calls (aggr_func or function)
    if (t === "function") {
      const fnName = extractFuncName(obj.name);
      if (fnName && FORBIDDEN_SQL_FUNCTIONS.has(fnName.toLowerCase())) {
        errors.push(`Disallowed PostgreSQL function: ${fnName}`);
      }
    }

    // Check column references for forbidden PII columns
    if (t === "column_ref") {
      const col = extractColumnName(obj.column);
      if (col && FORBIDDEN_COLUMNS.has(col.toLowerCase())) {
        errors.push(`Disallowed sensitive column reference: ${col}`);
      }
    }
  }

  // Check `from` clauses for whitelisted tables
  if (Array.isArray(obj.from)) {
    for (const entry of obj.from) {
      if (entry && typeof entry === "object") {
        const f = entry as Record<string, unknown>;
        if (typeof f.table === "string" && f.table.length > 0) {
          const db = typeof f.db === "string" && f.db.length > 0 ? f.db.toLowerCase() : "";
          const tbl = f.table.toLowerCase();
          if (!db && cteNames.has(tbl)) {
            // Valid CTE reference
          } else {
            const qualified = db ? `${db}.${tbl}` : tbl;
            tablesFound.add(qualified);
            if (!ALLOWED_ANALYTICS_TABLES.has(qualified)) {
              errors.push(
                `Table '${qualified}' is not in the whitelisted analytics.* Star Schema.`
              );
            }
          }
        }
      }
    }
  }

  for (const v of Object.values(obj)) {
    walkAstForSafety(v, cteNames, tablesFound, errors);
  }
}

function extractFuncName(nameNode: unknown): string {
  if (typeof nameNode === "string") return nameNode;
  if (nameNode && typeof nameNode === "object") {
    const obj = nameNode as Record<string, unknown>;
    if (Array.isArray(obj.name) && obj.name.length > 0) {
      const first = obj.name[0] as Record<string, unknown>;
      if (typeof first?.value === "string") return first.value;
    }
    if (typeof obj.value === "string") return obj.value;
  }
  return "";
}

function extractColumnName(colNode: unknown): string {
  if (typeof colNode === "string") return colNode;
  if (colNode && typeof colNode === "object") {
    const expr = (colNode as Record<string, unknown>).expr as Record<string, unknown> | undefined;
    if (expr && typeof expr.value === "string") return expr.value;
    const val = (colNode as Record<string, unknown>).value;
    if (typeof val === "string") return val;
  }
  return "";
}

function enforceOuterLimit(sql: string, ast: Record<string, unknown>, maxLimit: number): { sql: string; limit: number } {
  const limitObj = ast.limit as { value?: Array<{ value?: unknown }> } | null | undefined;
  const currentLimit =
    limitObj && Array.isArray(limitObj.value) && limitObj.value.length > 0
      ? Number(limitObj.value[0]?.value)
      : NaN;

  if (Number.isFinite(currentLimit) && currentLimit > 0 && currentLimit <= maxLimit) {
    return { sql, limit: currentLimit };
  }

  // Replace trailing LIMIT N if > maxLimit, otherwise append LIMIT maxLimit
  const trailingLimitRe = /\bLIMIT\s+(\d+)(\s+OFFSET\s+\d+)?\s*$/i;
  if (trailingLimitRe.test(sql)) {
    const clamped = sql.replace(trailingLimitRe, (_m, _n, offsetPart) => {
      return `LIMIT ${maxLimit}${offsetPart || ""}`;
    });
    return { sql: clamped, limit: maxLimit };
  }

  return { sql: `${sql}\nLIMIT ${maxLimit}`, limit: maxLimit };
}

export function validateAndHardenSql(rawSql: string, maxLimit = 200): SqlValidationResult {
  const cleaned = stripTrailingSemicolon(stripMarkdownFences(rawSql || ""));
  if (!cleaned) {
    return { valid: false, tables: [], reason: "Empty SQL query." };
  }

  // Reject SQL comments that could hide stacked payloads or confuse regex fallbacks
  if (/\/\*|--/.test(cleaned)) {
    return { valid: false, tables: [], reason: "SQL comments (-- or /* */) are not permitted." };
  }

  // Fast check for multiple statements separated by semicolons outside string literals
  const withoutStrings = cleaned.replace(/'(?:''|[^'])*'/g, "''");
  if (withoutStrings.includes(";")) {
    return { valid: false, tables: [], reason: "Multiple SQL statements are not permitted." };
  }

  if (RAW_DANGEROUS_PATTERN.test(withoutStrings)) {
    return {
      valid: false,
      tables: [],
      reason: "Only read-only SELECT statements are permitted.",
    };
  }

  let parsed: unknown;
  try {
    parsed = parser.astify(cleaned, { database: "Postgresql" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      tables: [],
      reason: `PostgreSQL syntax parse error: ${msg.slice(0, 180)}`,
    };
  }

  const statements = Array.isArray(parsed) ? parsed : [parsed];
  if (statements.length !== 1) {
    return {
      valid: false,
      tables: [],
      reason: `Expected exactly 1 SELECT statement, found ${statements.length}.`,
    };
  }

  const root = statements[0] as Record<string, unknown>;
  if (String(root?.type || "").toLowerCase() !== "select") {
    return {
      valid: false,
      tables: [],
      reason: `Only SELECT statements are allowed (got ${String(root?.type || "unknown")}).`,
    };
  }

  // Block SELECT ... INTO
  if (root.into && typeof root.into === "object" && (root.into as Record<string, unknown>).position) {
    return { valid: false, tables: [], reason: "SELECT INTO is not permitted." };
  }

  const cteNames = new Set<string>();
  collectCteNames(root, cteNames);

  const tablesFound = new Set<string>();
  const errors: string[] = [];
  walkAstForSafety(root, cteNames, tablesFound, errors);

  if (errors.length > 0) {
    return {
      valid: false,
      tables: Array.from(tablesFound),
      reason: errors[0],
    };
  }

  if (tablesFound.size === 0) {
    return {
      valid: false,
      tables: [],
      reason: "Query must read from at least one whitelisted analytics.* table.",
    };
  }

  const hardened = enforceOuterLimit(cleaned, root, maxLimit);
  return {
    valid: true,
    sql: hardened.sql,
    tables: Array.from(tablesFound),
    limitApplied: hardened.limit,
  };
}
