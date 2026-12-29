'use strict';

/**
 * Ensure every ready-made catalog item has a DB availability row.
 * INSERT OR IGNORE preserves any availability changes made later by the admin.
 * Newly added catalog items default to available; removals from the catalog simply
 * stop being displayed (their DB row is harmless).
 */
function syncReadyMadeAvailability(db, catalog) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO ready_made_availability (item_id, available) VALUES (?, 1)',
  );
  for (const item of catalog.ready_made || []) {
    insert.run(item.id);
  }
}

/** Return catalog ready-made items combined with their admin-controlled availability. */
function listReadyMade(db, catalog) {
  syncReadyMadeAvailability(db, catalog);
  const rows = db.prepare('SELECT item_id, available FROM ready_made_availability').all();
  const availability = new Map(rows.map((row) => [row.item_id, Boolean(row.available)]));
  return (catalog.ready_made || []).map((item) => ({
    ...item,
    available: availability.get(item.id) !== false,
  }));
}

module.exports = { syncReadyMadeAvailability, listReadyMade };
