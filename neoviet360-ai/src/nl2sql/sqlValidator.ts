/**
 * PostgreSQL AST Validator & Hardener for Guarded NL2SQL.
 *
 * Uses `node-sql-parser` (PostgreSQL dialect) to guarantee:
 *  1. Exactly ONE `SELECT` statement (blocks all DML/DDL/utility/multi-statement queries).
 *  2. Every referenced table belongs to the 7 whitelisted `analytics.*` tables (CTE aliases allowed).
 *  3. Rejects `SELECT *` and `alias.*` everywhere (while preserving `COUNT(*)`).
 *  4. Blocks sensitive PII columns (email, phone, full_name, national_id, password_hash, etc.)
 *     anywhere in the query including aliases, subqueries, CTEs, whole-row references, and
 *     row-serialization / dangerous PG system functions (e.g., row_to_json, to_jsonb, json_agg).
 *  5. Blocks system schemas (`pg_catalog`, `information_schema`, `public`, `auth`, etc.).
 *  6. Enforces valid positive `LIMIT <= maxLimit` (default 200) on the outermost query.
 */

// Load only the 300 KB PostgreSQL dialect parser instead of all 12 SQL dialects (~30 MB).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Parser } = require("node-sql-parser/build/postgresql") as {
  Parser: new () => { astify: (sql: string, opt?: { database?: string }) => unknown };
};
import {
  ALLOWED_ANALYTICS_TABLES,
  FORBIDDEN_COLUMNS,
  FORBIDDEN_SCHEMAS,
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
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|REVOKE|CREATE|COPY|EXECUTE|PREPARE|DO|CALL|LOCK|VACUUM|MERGE|EXPLAIN|SHOW|SET\s+ROLE|SET\s+SESSION)\b/i;

const DISALLOWED_NODE_TYPES = new Set([
  "insert",
  "update",
  "delete",
  "drop",
  "alter",
  "create",
  "replace",
  "truncate",
  "grant",
  "revoke",
  "explain",
  "show",
  "set",
  "do",
  "call",
  "copy",
  "merge",
  "vacuum",
  "lock",
]);

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:sql|postgresql|postgres)?\s*([\s\S]*?)```$/i);
  return (fenced ? fenced[1] : trimmed).trim();
}

function stripTrailingSemicolon(sql: string): string {
  return sql.replace(/;\s*$/, "").trim();
}

function normalizeIdentifier(raw: string): string {
  return raw.replace(/^"+|"+$/g, "").trim().toLowerCase();
}

function extractStringVal(node: unknown): string {
  if (typeof node === "string") return node;
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (obj.expr && typeof obj.expr === "object") {
      const exprVal = (obj.expr as Record<string, unknown>).value;
      if (typeof exprVal === "string") return exprVal;
    }
    if (typeof obj.value === "string") return obj.value;
  }
  return "";
}

function extractFuncMeta(nameNode: unknown): { schema: string; name: string } {
  if (typeof nameNode === "string") {
    return { schema: "", name: nameNode };
  }
  if (nameNode && typeof nameNode === "object") {
    const obj = nameNode as Record<string, unknown>;
    const schema = extractStringVal(obj.schema);
    if (Array.isArray(obj.name) && obj.name.length > 0) {
      const last = obj.name[obj.name.length - 1] as Record<string, unknown>;
      const first = obj.name[0] as Record<string, unknown>;
      if (obj.name.length >= 2 && typeof first?.value === "string" && typeof last?.value === "string") {
        return { schema: schema || first.value, name: last.value };
      }
      if (typeof last?.value === "string") {
        return { schema, name: last.value };
      }
    }
    if (typeof obj.value === "string") {
      return { schema, name: obj.value };
    }
  }
  return { schema: "", name: "" };
}

function extractColumnName(colNode: unknown): string {
  if (typeof colNode === "string") return colNode;
  return extractStringVal(colNode);
}

function extractTableRef(tableNode: unknown): string {
  return extractStringVal(tableNode);
}

function collectRelationIdentifiers(
  node: unknown,
  cteNames: Set<string>,
  relationIds: Set<string>
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectRelationIdentifiers(item, cteNames, relationIds);
    return;
  }
  const obj = node as Record<string, unknown>;

  if (Array.isArray(obj.with)) {
    for (const cte of obj.with) {
      if (cte && typeof cte === "object") {
        const cteName = normalizeIdentifier(extractStringVal((cte as Record<string, unknown>).name));
        if (cteName) {
          cteNames.add(cteName);
          relationIds.add(cteName);
        }
      }
    }
  }

  if (Array.isArray(obj.from)) {
    for (const entry of obj.from) {
      if (entry && typeof entry === "object") {
        const f = entry as Record<string, unknown>;
        if (typeof f.table === "string" && f.table.length > 0) {
          relationIds.add(normalizeIdentifier(f.table));
        }
        const alias = normalizeIdentifier(extractStringVal(f.as));
        if (alias) {
          relationIds.add(alias);
        }
      }
    }
  }

  for (const v of Object.values(obj)) {
    collectRelationIdentifiers(v, cteNames, relationIds);
  }
}

function walkAstForSafety(
  node: unknown,
  cteNames: Set<string>,
  relationIds: Set<string>,
  tablesFound: Set<string>,
  errors: string[]
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAstForSafety(item, cteNames, relationIds, tablesFound, errors);
    return;
  }

  const obj = node as Record<string, unknown>;

  // Block SELECT ... INTO anywhere (including subqueries/CTEs)
  if (obj.into && typeof obj.into === "object" && (obj.into as Record<string, unknown>).position) {
    errors.push("SELECT INTO is not permitted.");
    return;
  }

  // Block raw wildcard columns array/string on SELECT
  if (obj.columns === "*") {
    errors.push("Wildcard SELECT * is not permitted; list explicit non-PII columns.");
  }

  // Check column/table aliases for forbidden PII identifiers
  if (typeof obj.as === "string" && obj.as.trim().length > 0) {
    const aliasNorm = normalizeIdentifier(obj.as);
    if (FORBIDDEN_COLUMNS.has(aliasNorm)) {
      errors.push(`Disallowed sensitive identifier in alias: ${obj.as}`);
    }
  }

  // Check CTE column lists for forbidden PII identifiers
  if (Array.isArray(obj.with)) {
    for (const cte of obj.with) {
      if (cte && typeof cte === "object") {
        const cteObj = cte as Record<string, unknown>;
        const cteName = normalizeIdentifier(extractStringVal(cteObj.name));
        if (FORBIDDEN_COLUMNS.has(cteName)) {
          errors.push(`Disallowed sensitive identifier in CTE name: ${cteName}`);
        }
        if (Array.isArray(cteObj.columns)) {
          for (const c of cteObj.columns) {
            const colNorm = normalizeIdentifier(extractStringVal(c));
            if (colNorm && FORBIDDEN_COLUMNS.has(colNorm)) {
              errors.push(`Disallowed sensitive column in CTE column list: ${colNorm}`);
            }
          }
        }
      }
    }
  }

  if (typeof obj.type === "string") {
    const t = obj.type.toLowerCase();
    if (DISALLOWED_NODE_TYPES.has(t)) {
      errors.push(`Disallowed SQL statement type: ${t.toUpperCase()}`);
      return;
    }

    // Check function & aggregate function calls (including schema-qualified calls)
    if (t === "function" || t === "aggr_func") {
      const { schema, name } = extractFuncMeta(obj.name);
      const schemaNorm = normalizeIdentifier(schema);
      const fnNorm = normalizeIdentifier(name);
      if (schemaNorm) {
        if (FORBIDDEN_SCHEMAS.has(schemaNorm) || schemaNorm !== "analytics") {
          errors.push(`Schema-qualified function '${schemaNorm}.${fnNorm}' is not permitted.`);
        }
      }
      if (fnNorm && FORBIDDEN_SQL_FUNCTIONS.has(fnNorm)) {
        errors.push(`Disallowed PostgreSQL function: ${fnNorm}`);
      }
    }

    // Check column references for SELECT *, PII columns, system schemas, and whole-row references
    if (t === "column_ref") {
      const rawCol = extractColumnName(obj.column);
      const rawTable = extractTableRef(obj.table);
      const colNorm = normalizeIdentifier(rawCol);
      const tableNorm = normalizeIdentifier(rawTable);

      if (rawCol === "*" || colNorm === "*") {
        errors.push("Wildcard SELECT * / table.* is not permitted; specify explicit non-PII columns.");
      }

      if (colNorm && FORBIDDEN_COLUMNS.has(colNorm)) {
        errors.push(`Disallowed sensitive column reference: ${rawCol}`);
      }

      if (tableNorm && (FORBIDDEN_SCHEMAS.has(tableNorm) || tableNorm === "analytics")) {
        errors.push(`Whole-row or schema-qualified reference '${tableNorm}.${rawCol}' is not permitted.`);
      }

      if (!tableNorm && colNorm && relationIds.has(colNorm)) {
        errors.push(`Whole-row reference '${rawCol}' is not permitted.`);
      }
    }
  }

  // Check `from` clauses for whitelisted tables and blocked schemas
  if (Array.isArray(obj.from)) {
    for (const entry of obj.from) {
      if (entry && typeof entry === "object") {
        const f = entry as Record<string, unknown>;
        if (typeof f.table === "string" && f.table.length > 0) {
          const db = typeof f.db === "string" && f.db.length > 0 ? normalizeIdentifier(f.db) : "";
          const tbl = normalizeIdentifier(f.table);
          if (db && FORBIDDEN_SCHEMAS.has(db)) {
            errors.push(
              `Table '${db}.${tbl}' (schema '${db}') is not in the whitelisted analytics.* Star Schema.`
            );
          } else if (!db && cteNames.has(tbl)) {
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

  // Validate any LIMIT clauses encountered in the query (block LIMIT ALL, LIMIT 0, negative)
  if (obj.limit && typeof obj.limit === "object") {
    const limitObj = obj.limit as { value?: Array<{ type?: string; value?: unknown }> };
    if (Array.isArray(limitObj.value) && limitObj.value.length > 0) {
      const firstVal = limitObj.value[0];
      const num = Number(firstVal?.value);
      if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
        errors.push(`Invalid LIMIT clause value '${String(firstVal?.value ?? "")}'; must be a positive integer.`);
      }
    }
  }

  for (const v of Object.values(obj)) {
    walkAstForSafety(v, cteNames, relationIds, tablesFound, errors);
  }
}

function getOutermostSelect(ast: Record<string, unknown>): Record<string, unknown> {
  let cursor = ast;
  while (cursor && typeof cursor._next === "object" && cursor._next !== null) {
    cursor = cursor._next as Record<string, unknown>;
  }
  return cursor;
}

function enforceOuterLimit(
  sql: string,
  ast: Record<string, unknown>,
  maxLimit: number
): { sql: string; limit: number } {
  const outer = getOutermostSelect(ast);
  const limitObj = (outer.limit || ast.limit) as { value?: Array<{ value?: unknown }> } | null | undefined;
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
  const relationIds = new Set<string>();
  collectRelationIdentifiers(root, cteNames, relationIds);

  const tablesFound = new Set<string>();
  const errors: string[] = [];
  walkAstForSafety(root, cteNames, relationIds, tablesFound, errors);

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
