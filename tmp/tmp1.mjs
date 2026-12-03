import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { detectFactKey } from '../core/tree/fact-key.mjs';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const ids = db.prepare('select id, text from summary').all();
const textOf = new Map(ids.map(r => [r.id, r.text]));
// load saved numpy arrays via json fallback: regenerate pairs in python is heavy; instead read from a json we write here
console.log('summary rows', ids.length);
