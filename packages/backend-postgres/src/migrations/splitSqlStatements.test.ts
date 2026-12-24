import { MigrationError } from '@quatrain/backend-migrations'
import {
   isTransactionControlStatement,
   splitSqlStatements,
} from './splitSqlStatements'

describe('splitSqlStatements', () => {
   it('should split simple statements delimited by semicolons', () => {
      const sql = `
         CREATE TABLE widgets (id serial PRIMARY KEY, name text);
         CREATE INDEX idx_widgets_name ON widgets(name);
      `
      const statements = splitSqlStatements(sql)
      expect(statements).toHaveLength(2)
      expect(statements[0]).toContain('CREATE TABLE widgets')
      expect(statements[1]).toContain('CREATE INDEX idx_widgets_name')
   })

   it('should not split semicolons inside single-quoted strings', () => {
      const sql = `
         INSERT INTO logs (message) VALUES ('Hello; World');
         INSERT INTO logs (message) VALUES ('Another; statement; with; semicolons');
      `
      const statements = splitSqlStatements(sql)
      expect(statements).toHaveLength(2)
      expect(statements[0]).toBe("INSERT INTO logs (message) VALUES ('Hello; World')")
      expect(statements[1]).toBe(
         "INSERT INTO logs (message) VALUES ('Another; statement; with; semicolons')"
      )
   })

   it('should handle SQL doubled single quotes containing semicolons', () => {
      const sql = `
         INSERT INTO logs (message) VALUES ('it''s; fine');
         SELECT 1;
      `
      const statements = splitSqlStatements(sql)
      expect(statements).toHaveLength(2)
      expect(statements[0]).toBe("INSERT INTO logs (message) VALUES ('it''s; fine')")
      expect(statements[1]).toBe('SELECT 1')
   })

   it('should treat backslash as literal in standard single-quoted strings', () => {
      const sql = `SELECT 'C:\\path\\'; SELECT 2;`
      const statements = splitSqlStatements(sql)
      expect(statements).toEqual(["SELECT 'C:\\path\\'", 'SELECT 2'])
   })

   it('should handle E-prefixed escape strings with backslash escapes', () => {
      const sql = `SELECT E'it\\'s; still \\\\ inside'; SELECT e'line\\n;two';`
      const statements = splitSqlStatements(sql)
      expect(statements).toEqual([
         "SELECT E'it\\'s; still \\\\ inside'",
         "SELECT e'line\\n;two'",
      ])
   })

   it('should not split semicolons inside double-quoted identifiers with doubled quotes', () => {
      const sql = `CREATE TABLE "acme;""tbl""" ("col;1" int); SELECT 1;`
      const statements = splitSqlStatements(sql)
      expect(statements).toEqual([
         'CREATE TABLE "acme;""tbl""" ("col;1" int)',
         'SELECT 1',
      ])
   })

   it('should not split semicolons inside dollar-quoted function blocks ($$)', () => {
      const sql = `
         CREATE OR REPLACE FUNCTION update_updated_at_column()
         RETURNS TRIGGER AS $$
         BEGIN
            NEW.updated_at = now();
            RETURN NEW;
         END;
         $$ language 'plpgsql';

         CREATE TRIGGER update_widgets_updated_at
         BEFORE UPDATE ON widgets
         FOR EACH ROW EXECUTE PROCEDURE update_updated_at_column();
      `
      const statements = splitSqlStatements(sql)
      expect(statements).toHaveLength(2)
      expect(statements[0]).toContain('NEW.updated_at = now();')
      expect(statements[0]).toContain("language 'plpgsql'")
      expect(statements[1]).toContain('CREATE TRIGGER update_widgets_updated_at')
   })

   it('should handle named dollar-quoted blocks ($func$ and $_tag1$)', () => {
      const sql = `
         CREATE OR REPLACE FUNCTION test_func() RETURNS void AS $_func1$
         BEGIN
            PERFORM 1;
            PERFORM 2;
         END;
         $_func1$ LANGUAGE plpgsql;
      `
      const statements = splitSqlStatements(sql)
      expect(statements).toHaveLength(1)
      expect(statements[0]).toContain('$_func1$')
      expect(statements[0]).toContain('PERFORM 1;')
   })

   it('should not treat identifiers containing $ (a$b$c) or parameters ($1) as dollar-quote tags', () => {
      const sql = `SELECT a$b$c FROM t WHERE x = $1; SELECT $1$2;`
      const statements = splitSqlStatements(sql)
      expect(statements).toEqual([
         'SELECT a$b$c FROM t WHERE x = $1',
         'SELECT $1$2',
      ])
   })

   it('should handle line comments and nested block comments', () => {
      const sql = `
         -- First table comment with semicolon; inside
         CREATE TABLE orders (id int);
         /* outer /* nested ; comment */ still outer ; */
         CREATE TABLE items (id int);
      `
      const statements = splitSqlStatements(sql)
      expect(statements).toHaveLength(2)
      expect(statements[0]).toContain('CREATE TABLE orders')
      expect(statements[1]).toContain('CREATE TABLE items')
   })

   it('should end line comments on CR as well as LF and CRLF', () => {
      const crStatements = splitSqlStatements('SELECT 1; -- c\rSELECT 2;')
      expect(crStatements).toEqual(['SELECT 1', '-- c\rSELECT 2'])

      const crlfStatements = splitSqlStatements('SELECT 1; -- c\r\nSELECT 2;')
      expect(crlfStatements).toEqual(['SELECT 1', '-- c\r\nSELECT 2'])

      expect(isTransactionControlStatement('-- c\rCOMMIT')).toBe(true)
      expect(isTransactionControlStatement('-- c\r\nCOMMIT')).toBe(true)
      expect(isTransactionControlStatement('-- c\nCOMMIT')).toBe(true)
   })

   it('should drop comments-only fragments and preserve exact trimmed statement text', () => {
      const sql = `
         -- only a comment
         ;
         /* block only */;
         SELECT  1   AS   one;
         -- trailing comment only
         /* trailing /* nested */ comment */
      `
      const statements = splitSqlStatements(sql)
      expect(statements).toEqual(['SELECT  1   AS   one'])
   })

   it('should handle trailing statement without semicolon', () => {
      const sql = `SELECT 1; SELECT 2`
      const statements = splitSqlStatements(sql)
      expect(statements).toHaveLength(2)
      expect(statements[0]).toBe('SELECT 1')
      expect(statements[1]).toBe('SELECT 2')
   })

   it('should return an empty array for empty or whitespace-only input', () => {
      expect(splitSqlStatements('')).toEqual([])
      expect(splitSqlStatements('   \n\t  ')).toEqual([])
      expect(splitSqlStatements(';;;')).toEqual([])
   })

   it('should throw M006 on unterminated constructs', () => {
      const cases: Array<{ sql: string; construct: string }> = [
         { sql: "SELECT 'unterminated", construct: 'string' },
         { sql: "SELECT E'unterminated\\'", construct: 'string' },
         { sql: 'SELECT "unterminated', construct: 'identifier' },
         { sql: '/* outer /* inner */ still open', construct: 'comment' },
         { sql: 'SELECT $$unterminated', construct: 'dollar quote' },
         { sql: 'SELECT $tag$unterminated', construct: 'dollar quote' },
      ]

      for (const { sql, construct } of cases) {
         let caught: unknown
         try {
            splitSqlStatements(sql)
         } catch (err) {
            caught = err
         }
         expect(caught).toBeInstanceOf(MigrationError)
         expect((caught as MigrationError).code).toBe('M006')
         expect((caught as MigrationError).message).toContain(
            `cannot split migration SQL: unterminated ${construct}`
         )
      }
   })
})
