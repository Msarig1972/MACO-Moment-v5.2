const Database = require('better-sqlite3');
const db = new Database('data/main.db', { readonly: true });
const soldier = db.prepare('SELECT confluenceStateJson FROM soldiers WHERE symbol=?').get('BULLAUSDT');
if (!soldier || !soldier.confluenceStateJson) {
  console.log('ERROR: Soldier not found or confluenceStateJson missing');
  process.exit(1);
}
try {
  const state = JSON.parse(soldier.confluenceStateJson);
  console.log('=== CONFLUENCE STATE SNAPSHOT ===');
  console.log('lastTrackedSymbol:', state.lastTrackedSymbol);
  console.log('hasSeenFirstReversal:', state.hasSeenFirstReversal);
  console.log('prevHAColors:', state.prevHAColors);
  console.log('isNewSoldier:', state.isNewSoldier);
} catch (e) {
  console.log('ERROR parsing JSON:', e.message);
}