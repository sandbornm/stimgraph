import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

type Row = Record<string, unknown>;

class TestStatement {
  readonly database: DatabaseSync;
  readonly sql: string;
  readonly values: SQLInputValue[];

  constructor(database: DatabaseSync, sql: string, values: SQLInputValue[] = []) {
    this.database = database;
    this.sql = sql;
    this.values = values;
  }

  bind(...values: SQLInputValue[]) {
    return new TestStatement(this.database, this.sql, values);
  }

  execute() {
    const statement = this.database.prepare(this.sql);
    if (statement.columns().length) return { results: statement.all(...this.values) as Row[], success: true, meta: { changes: 0 } };
    return { results: [] as Row[], success: true, meta: { changes: Number(statement.run(...this.values).changes) } };
  }

  async all<T = Row>() {
    return this.execute() as unknown as { results: T[]; success: boolean; meta: { changes: number } };
  }

  async run() {
    return this.execute();
  }

  async first<T = Row>(): Promise<T | null> {
    return (this.database.prepare(this.sql).get(...this.values) ?? null) as T | null;
  }
}

export function createTestD1(path: string): D1Database {
  const database = new DatabaseSync(path);
  database.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  return {
    prepare: (sql: string) => new TestStatement(database, sql),
    async batch(statements: TestStatement[]) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((statement) => statement.execute());
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    async exec(sql: string) {
      database.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;
}
