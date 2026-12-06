import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Outcome, PrintJob } from '../../contracts/print.ts';
import { check } from './problem.ts';

type Row = Omit<PrintJob, 'cups_ids'> & { agent: string | null; pdf: Uint8Array | null; fingerprint: string; cups_ids: string | null };

export class Queue {
  private readonly db: DatabaseSync;
  onChange = () => {};

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 10000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, printer TEXT NOT NULL, request_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL, pdf BLOB, copies INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued', agent TEXT, cups_id TEXT, detail TEXT,
        created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        completed_copies INTEGER, cups_ids TEXT,
        UNIQUE(printer, request_key)
      );
      CREATE INDEX IF NOT EXISTS queue_order ON jobs(printer,state,created);
      CREATE UNIQUE INDEX IF NOT EXISTS one_inflight ON jobs(printer) WHERE state='claimed';
    `);
    this.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(jobs)').all().map((column) => column.name);
      if (!columns.includes('completed_copies')) this.db.exec('ALTER TABLE jobs ADD COLUMN completed_copies INTEGER');
      if (!columns.includes('cups_ids')) this.db.exec('ALTER TABLE jobs ADD COLUMN cups_ids TEXT');
    });
  }

  close() {
    this.db.close();
  }

  ping() {
    this.db.prepare('SELECT 1 FROM jobs LIMIT 1').get();
  }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private row(printer: string, id: string): Row {
    const row = this.db.prepare('SELECT * FROM jobs WHERE printer=? AND id=?').get(printer, id) as Row | undefined;
    check(row, 404, 'Job not found');
    return row;
  }

  private status(row: Row): PrintJob {
    const { id, printer, state, copies, created, cups_id, detail, completed_copies } = row;
    return {
      id, printer, state, copies, created, cups_id, detail, completed_copies,
      cups_ids: row.cups_ids === null ? null : JSON.parse(row.cups_ids),
    };
  }

  get(printer: string, id: string) {
    return this.status(this.row(printer, id));
  }

  submit(printer: string, key: string, fingerprint: string, pdf: Buffer, copies: number) {
    const result = this.transaction(() => {
      const found = this.db.prepare('SELECT * FROM jobs WHERE printer=? AND request_key=?').get(printer, key) as Row | undefined;
      if (found) {
        check(found.fingerprint === fingerprint, 409, 'Submission key already used for different content');
        return this.status(found);
      }
      const id = randomUUID().replaceAll('-', '');
      this.db.prepare('INSERT INTO jobs(id,printer,request_key,fingerprint,pdf,copies) VALUES(?,?,?,?,?,?)')
        .run(id, printer, key, fingerprint, pdf, copies);
      return this.get(printer, id);
    });
    this.onChange();
    return result;
  }

  readyJobs() {
    const rows = this.db.prepare(`
      SELECT printer, id FROM (
        SELECT printer, id, ROW_NUMBER() OVER (PARTITION BY printer ORDER BY state,created,rowid) AS rank
        FROM jobs WHERE state IN ('claimed','queued')
      ) WHERE rank=1
    `).all() as { printer: string; id: string }[];
    return new Map(rows.map(({ printer, id }) => [printer, id]));
  }

  claim(printer: string, agent: string, expected?: string | null) {
    return this.transaction(() => {
      const row = this.db.prepare(`
        SELECT * FROM jobs WHERE printer=? AND state IN ('claimed','queued') ORDER BY state,created,rowid LIMIT 1
      `).get(printer) as Row | undefined;
      if (!row || (expected != null && row.id !== expected)) return null;
      if (row.state === 'claimed') {
        check(row.agent === agent, 409, 'Another agent owns the active job');
      } else {
        this.db.prepare("UPDATE jobs SET state='claimed',agent=? WHERE id=?").run(agent, row.id);
      }
      if (!row.pdf) throw new Error('Active job has no PDF');
      return { id: row.id, copies: row.copies, pdf: Buffer.from(row.pdf).toString('base64') };
    });
  }

  finish(printer: string, id: string, outcome: Outcome) {
    const { agent, state, cups_id, detail, completed_copies = null, cups_ids = null } = outcome;
    const result = this.transaction(() => {
      const row = this.row(printer, id);
      check(row.agent === agent, 409, 'Job belongs to a different agent');
      if (completed_copies !== null && cups_ids !== null) {
        check(completed_copies <= row.copies && cups_ids.length <= row.copies &&
          (state !== 'printed' || completed_copies === row.copies), 400, 'Outcome copy count does not match the job');
      }
      const receipts = cups_ids === null ? null : JSON.stringify(cups_ids);
      if (row.state === 'printed' || row.state === 'failed' || row.state === 'uncertain') {
        // Older servers serialize JSON with different whitespace and Unicode escaping.
        const storedReceipts = row.cups_ids === null ? null : JSON.stringify(JSON.parse(row.cups_ids));
        check(row.state === state && row.cups_id === cups_id && row.detail === detail &&
          row.completed_copies === completed_copies && storedReceipts === receipts, 409, 'Job already has a different outcome');
        return this.status(row);
      }
      check(row.state === 'claimed', 409, 'Job has not been claimed');
      this.db.prepare(`
        UPDATE jobs SET state=?,cups_id=?,detail=?,completed_copies=?,cups_ids=?,pdf=NULL WHERE id=?
      `).run(state, cups_id, detail, completed_copies, receipts, id);
      return this.get(printer, id);
    });
    this.onChange();
    return result;
  }
}
