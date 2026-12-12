import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export function acquireWorkerLock(db: DatabaseSync): (() => void) | null {
  // shortcut: PID ownership assumes one host; use distributed leases before running workers across hosts.
  const token = randomUUID();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const owner = db.prepare("SELECT pid FROM ingestion_worker_lock WHERE name='ingestion'").get() as { pid: number } | undefined;
    if (owner) {
      try { process.kill(owner.pid, 0); db.exec('COMMIT;'); return null; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') { db.exec('COMMIT;'); return null; } }
    }
    db.prepare("INSERT INTO ingestion_worker_lock(name,pid,token) VALUES ('ingestion',?,?) ON CONFLICT(name) DO UPDATE SET pid=excluded.pid,token=excluded.token")
      .run(process.pid, token);
    db.exec('COMMIT;');
    return () => { db.prepare("DELETE FROM ingestion_worker_lock WHERE name='ingestion' AND token=?").run(token); };
  } catch (error) { db.exec('ROLLBACK;'); throw error; }
}
