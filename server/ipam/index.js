// Netzplan (IPAM) – eigenständiges Modul.
// Eigene Datenbank (DATA_DIR/ipam.db) und eigener Express-Router. Leitstand bindet es mit
//   app.use('/api/ipam', <Anmeldung>, createIpamModule({ dataDir }).router)
// ein; Anmeldung und Oberfläche stellt der Gastgeber. Abhängigkeit: public/ipcore.js (IP-Rechnung).
import express from 'express';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStore } from './store.js';

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  -- skey/ekey = erste/letzte Adresse als 32 Hex-Stellen (sortier- und vergleichbar)
  CREATE TABLE IF NOT EXISTS spaces (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort        INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS nets (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    family      INTEGER NOT NULL,
    network     TEXT NOT NULL,
    prefix      INTEGER NOT NULL,
    skey        TEXT NOT NULL,
    ekey        TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'free',
    vlan_id     INTEGER,
    vlan_name   TEXT NOT NULL DEFAULT '',
    location    TEXT NOT NULL DEFAULT '',
    gateway     TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT '',
    UNIQUE (space_id, family, skey, prefix)
  );
  CREATE INDEX IF NOT EXISTS nets_range ON nets (space_id, family, skey);

  CREATE TABLE IF NOT EXISTS addresses (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    family      INTEGER NOT NULL,
    address     TEXT NOT NULL,
    skey        TEXT NOT NULL,
    hostname    TEXT NOT NULL DEFAULT '',
    mac         TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'used',
    updated_at  TEXT NOT NULL DEFAULT '',
    UNIQUE (space_id, family, skey)
  );

  CREATE TABLE IF NOT EXISTS log (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at      TEXT NOT NULL,
    action  TEXT NOT NULL,
    detail  TEXT NOT NULL DEFAULT ''
  );
`;

export function createIpamModule({ dataDir, logger = console }) {
  const db = new DatabaseSync(path.join(dataDir, 'ipam.db'));
  db.exec(SCHEMA);
  const store = createStore(db);
  const router = express.Router();

  // Fehler aus der Eingabeprüfung als 400 melden, alles andere als echten Fehler
  const route = fn => (req, res) => {
    try {
      res.json(fn(req) ?? { ok: true });
    } catch (err) {
      if (store.isUserError(err)) return res.status(400).json({ error: err.message });
      logger.error('Netzplan:', err);
      res.status(500).json({ error: 'Interner Fehler im Netzplan' });
    }
  };
  const body = req => req.body || {};

  router.get('/', route(() => store.dump()));
  router.get('/log', route(req => store.logList(req.query.limit)));
  router.post('/spaces', route(req => store.createSpace(body(req))));
  router.put('/spaces/:id', route(req => store.updateSpace(req.params.id, body(req))));
  router.delete('/spaces/:id', route(req => store.removeSpace(req.params.id)));
  router.post('/nets', route(req => store.createNet(body(req))));
  router.post('/nets/bulk', route(req => store.updateMany(body(req).items)));
  router.post('/nets/bulk-delete', route(req => store.removeMany(body(req).ids, body(req).mode === 'all' ? 'all' : 'net')));
  router.put('/nets/:id', route(req => store.updateNet(req.params.id, body(req))));
  router.delete('/nets/:id', route(req => store.removeNet(req.params.id, req.query.mode === 'all' ? 'all' : 'net')));
  router.delete('/nets/:id/children', route(req => store.removeChildren(req.params.id)));
  router.post('/nets/:id/split', route(req => store.split(req.params.id, body(req))));
  router.post('/nets/:id/merge', route(req => store.merge(req.params.id, body(req))));
  router.post('/nets/:id/addresses', route(req => store.addAddresses(req.params.id, body(req))));
  router.post('/addresses', route(req => store.createAddress(body(req))));
  router.post('/addresses/bulk', route(req => store.updateAddresses(body(req).items)));
  router.post('/addresses/bulk-delete', route(req => store.removeAddresses(body(req).ids)));
  router.put('/addresses/:id', route(req => store.updateAddress(req.params.id, body(req))));
  router.delete('/addresses/:id', route(req => store.removeAddress(req.params.id)));
  router.post('/import', route(req => store.importCsv(body(req).space_id, body(req).text)));
  router.get('/export', (req, res) => {
    const what = req.query.what === 'addresses' ? 'addresses' : 'nets';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="netzplan-${what === 'addresses' ? 'adressen' : 'netze'}.csv"`);
    res.send(store.exportCsv(req.query.space, what));
  });

  return { router, store };
}
