import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db');
const backup = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.backup-20261130-factedge.db';
db.exec(`VACUUM INTO '${backup}'`);
console.log('backup ok', fs.statSync(backup).size);
db.exec(`CREATE TABLE IF NOT EXISTS fact_edge (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'same_fact',
  why TEXT,
  cos REAL,
  gram REAL,
  a_frag TEXT,
  b_frag TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
)`);
db.exec(`CREATE INDEX IF NOT EXISTS fact_edge_a ON fact_edge(a)`);
db.exec(`CREATE INDEX IF NOT EXISTS fact_edge_b ON fact_edge(b)`);
console.log('table ok');
