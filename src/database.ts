import type { QueryResult, QueryResultRow } from "pg";

export interface Database {
  query<T extends QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<T>>;
}
