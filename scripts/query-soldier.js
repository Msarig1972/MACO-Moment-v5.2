const Database = require('better-sqlite3');
const db = new Database('data/main.db');

// List all tables
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
console.log('=== TABLES ===');
console.log(tables.map(t => t.name).join(', '));

// Check for soldier-related tables
for (const t of tables) {
  const cols = db.prepare(`PRAGMA table_info(${t.name})`).all();
  console.log(`\n--- ${t.name} columns ---`);
  console.log(cols.map(c => c.name).join(', '));
}

// Search for LINKUSDT in any table that has a symbol column
for (const t of tables) {
  const cols = db.prepare(`PRAGMA table_info(${t.name})`).all();
  const hasSymbol = cols.some(c => c.name === 'symbol' || c.name === 'soldierId');
  if (hasSymbol) {
    try {
      const count = db.prepare(`SELECT COUNT(*) as cnt FROM ${t.name}`).get();
      console.log(`\n${t.name}: ${count.cnt} rows`);
      if (cols.some(c => c.name === 'symbol')) {
        const linkRows = db.prepare(`SELECT COUNT(*) as cnt FROM ${t.name} WHERE symbol LIKE '%LINK%'`).get();
        console.log(`  LINK rows: ${linkRows.cnt}`);
      }
    } catch(e) {
      console.log(`  Error: ${e.message}`);
    }
  }
}

db.close();
