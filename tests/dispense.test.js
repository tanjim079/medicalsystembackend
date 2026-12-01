import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { setTestJwks, setTestProfiles, setTestSessionValidator, clearRoleCache } from '../src/services/authService.js';
import { setTestDbHandler } from '../src/config/supabase.js';
import { unitsPerDay, durationDays, calculateQuantity } from '../src/services/dosage.js';

// In-memory HTTP dispatcher for Express
function request(app, options = {}, clientIp = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    Object.defineProperty(socket, 'remoteAddress', { value: clientIp });

    const req = new http.IncomingMessage(socket);
    req.method = options.method || 'GET';
    req.url = options.url || '/';

    const headers = { host: 'localhost' };
    if (options.headers) {
      for (const [k, v] of Object.entries(options.headers)) {
        headers[k.toLowerCase()] = v;
      }
    }
    req.headers = headers;

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);

    let body = '';
    res.write = (chunk, enc, cb) => {
      if (chunk) body += chunk;
      if (cb) cb();
      return true;
    };

    res.end = (chunk, enc, cb) => {
      if (chunk) body += chunk;
      if (cb) cb();

      let json = null;
      try {
        json = JSON.parse(body);
      } catch (e) {}

      resolve({
        statusCode: res.statusCode,
        headers: res.getHeaders(),
        body,
        json,
        req
      });
    };

    if (options.body) {
      const payload = typeof options.body === 'object' ? JSON.stringify(options.body) : String(options.body);
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(Buffer.byteLength(payload));
      req.push(payload);
      req.push(null);
    } else {
      req.push(null);
    }

    app.handle(req, res);
  });
}



describe('Dosage parsing', () => {
  test('Bangladeshi slot notation', () => {
    assert.equal(unitsPerDay('1+0+1'), 2);
    assert.equal(unitsPerDay('1+1+1'), 3);
    assert.equal(unitsPerDay('0+0+1'), 1);
    assert.equal(unitsPerDay('1-0-1'), 2);
    assert.equal(unitsPerDay('1 + 1'), 2);
    assert.equal(unitsPerDay('1+1+1+1'), 4);
    assert.equal(unitsPerDay('½+0+½'), 1);
    assert.equal(unitsPerDay('0+0+1/2'), 0.5);
    assert.equal(unitsPerDay('১+০+১'), 2, 'Bangla digits');
    assert.equal(unitsPerDay('1+0+1 after meal'), 2);
  });
  test('frequency words', () => {
    assert.equal(unitsPerDay('BD'), 2);
    assert.equal(unitsPerDay('1 tab TDS'), 3);
    assert.equal(unitsPerDay('2 tablets twice daily'), 4);
    assert.equal(unitsPerDay('once daily'), 1);
    assert.equal(unitsPerDay('QID'), 4);
  });
  test('unsafe or non-countable forms need a manual quantity', () => {
    assert.equal(unitsPerDay('2 tsp TDS'), null);
    assert.equal(unitsPerDay('apply on affected area'), null);
    assert.equal(unitsPerDay('10 ml BD'), null);
    assert.equal(unitsPerDay('as directed'), null);
    assert.equal(unitsPerDay('0+0+0'), null);
    assert.equal(unitsPerDay(''), null);
  });
  test('durations', () => {
    assert.equal(durationDays('7'), 7);
    assert.equal(durationDays('7 days'), 7);
    assert.equal(durationDays('2 weeks'), 14);
    assert.equal(durationDays('1 month'), 30);
    assert.equal(durationDays('continue'), null);
    assert.equal(durationDays('SOS'), null);
    assert.equal(durationDays(''), null);
  });
  test('quantity = units per day × days, rounded up', () => {
    assert.equal(calculateQuantity('1+0+1', '7'), 14);
    assert.equal(calculateQuantity('0+0+1/2', '5'), 3);
    assert.equal(calculateQuantity('1+1+1', '2 weeks'), 42);
    assert.equal(calculateQuantity('BD', '10 days'), 20);
    assert.equal(calculateQuantity('2 tsp TDS', '5'), null);
    assert.equal(calculateQuantity('1+0+1', 'continue'), null);
  });
});

/* In-memory tables with just enough of the query builder for the dispense flow. */
function createFakeDb(tables) {
  const calls = [];
  const handler = (table) => {
    const state = { table, filters: [], update: null, single: false };
    calls.push(state);
    const matches = (row) => state.filters.every(([op, col, val]) => (op === 'eq' ? String(row[col]) === String(val) : String(row[col]) !== String(val)));
    const run = () => {
      const rows = tables[table] || [];
      if (state.failUpdate) return { data: null, error: { message: 'db down' } };
      if (state.update) {
        const hit = rows.filter(matches);
        hit.forEach((r) => Object.assign(r, structuredClone(state.update)));
        return { data: structuredClone(hit), error: null };
      }
      return { data: structuredClone(rows.filter(matches)), error: null };
    };
    const builder = {
      select: () => builder,
      eq: (c, v) => { state.filters.push(['eq', c, v]); return builder; },
      neq: (c, v) => { state.filters.push(['neq', c, v]); return builder; },
      update: (payload) => { state.update = payload; if (tables.__failUpdates?.[table]) state.failUpdate = true; return builder; },
      maybeSingle: async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; },
      then: (resolve) => resolve(run()),
    };
    return builder;
  };
  return { handler, calls };
}

const RECEPTION = 'c8888888-8888-8888-8888-888888888888';
const STUDENT = 'a1111111-1111-1111-1111-111111111111';
const DOCTOR = 'd4444444-4444-4444-4444-444444444444';

describe('Dispensing deducts medicine stock', () => {
  let keyPair; let receptionToken; let studentToken; let doctorToken;
  const kid = 'dispense-key';
  let tables; let db;
  let ip = 1;
  const call = (method, url, token, body) => request(app, { method, url, body, headers: { authorization: `Bearer ${token}` } }, `10.77.0.${ip++ % 250}`);

  async function makeToken(sub, role) {
    const h = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid })).toString('base64url');
    const p = Buffer.from(JSON.stringify({
      sub, email: `${role}@ruet.ac.bd`, iss: `${env.SUPABASE_URL}/auth/v1`, aud: 'authenticated', role: 'authenticated',
      app_metadata: { role }, user_metadata: { role, name: 'Md. Saroar Jahan' },
      exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000)
    })).toString('base64url');
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, Buffer.from(`${h}.${p}`));
    return `${h}.${p}.${Buffer.from(sig).toString('base64url')}`;
  }

  before(async () => {
    keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    Object.assign(jwk, { kid, alg: 'ES256', use: 'sig' });
    setTestJwks({ keys: [jwk] });
    setTestProfiles({ [RECEPTION]: 'receptionist', [STUDENT]: 'student', [DOCTOR]: 'doctor' });
    setTestSessionValidator(async () => ({ valid: true }));
    receptionToken = await makeToken(RECEPTION, 'receptionist');
    studentToken = await makeToken(STUDENT, 'student');
    doctorToken = await makeToken(DOCTOR, 'doctor');
  });

  beforeEach(() => {
    clearRoleCache();
    tables = {
      medicines: [
        { id: 'm-napa', name: 'Napa 500mg', stock: 100 },
        { id: 'm-seclo', name: 'Seclo 20mg', stock: 10 },
        { id: 'm-syrup', name: 'Ambrox Syrup', stock: 5 },
      ],
      prescriptions: [{
        id: 'rx-1', patientId: '2204002', patientName: 'Sheikh Tanjim Ahmed', doctorId: DOCTOR, doctorName: 'Dr. A',
        date: '2026-12-01', diagnosis: 'Fever', advice: '', status: 'pending', createdAt: '2026-12-01T04:00:00Z',
        medicines: { items: [
          { medicineId: 'm-napa', name: 'Napa 500mg', dosage: '1+1+1', days: '5' },
          { medicineId: 'm-seclo', name: 'Seclo 20mg', dosage: '1+0+1', days: '7 days' },
          { medicineId: 'm-syrup', name: 'Ambrox Syrup', dosage: '2 tsp TDS', days: '5' },
        ], tests: [] }
      }],
    };
    db = createFakeDb(tables);
    setTestDbHandler(db.handler);
  });

  const stock = (id) => tables.medicines.find((m) => m.id === id).stock;

  test('receptionists can preview quantities and stock', async () => {
    const res = await call('GET', '/api/prescriptions/rx-1/dispense-preview', receptionToken);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json.items.map((i) => [i.name, i.calculatedQuantity, i.stock]), [
      ['Napa 500mg', 15, 100], ['Seclo 20mg', 14, 10], ['Ambrox Syrup', null, 5],
    ]);
  });

  test('a line without a calculable quantity must be filled in', async () => {
    const res = await call('POST', '/api/prescriptions/rx-1/dispense', receptionToken, {});
    assert.equal(res.statusCode, 400);
    assert.equal(res.json.code, 'QUANTITY_REQUIRED');
    assert.deepEqual(res.json.lines, [2]);
    assert.equal(stock('m-napa'), 100, 'nothing deducted');
    assert.equal(tables.prescriptions[0].status, 'pending');
  });

  test('insufficient stock is refused without changing anything', async () => {
    const res = await call('POST', '/api/prescriptions/rx-1/dispense', receptionToken, { items: [{ line: 2, quantity: 1 }] });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json.code, 'INSUFFICIENT_STOCK');
    assert.match(res.json.error, /Seclo 20mg \(need 14, 10 in stock\)/);
    assert.equal(stock('m-napa'), 100);
    assert.equal(tables.prescriptions[0].status, 'pending');
  });

  test('dispensing deducts stock by dosage × days and records what was given', async () => {
    const res = await call('POST', '/api/prescriptions/rx-1/dispense', receptionToken, {
      items: [{ line: 1, quantity: 10 }, { line: 2, quantity: 1 }], // only 10 Seclo available; 1 bottle of syrup
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.json));
    assert.equal(stock('m-napa'), 85, '1+1+1 × 5 days = 15');
    assert.equal(stock('m-seclo'), 0);
    assert.equal(stock('m-syrup'), 4);
    assert.equal(res.json.prescription.status, 'dispensed');
    const rec = tables.prescriptions[0].medicines.dispensed;
    assert.equal(rec.byName, 'Md. Saroar Jahan');
    assert.deepEqual(rec.items.map((i) => [i.name, i.quantity, i.calculatedQuantity]), [
      ['Napa 500mg', 15, 15], ['Seclo 20mg', 10, 14], ['Ambrox Syrup', 1, null],
    ]);
    assert.equal(res.json.prescription.dispensed.items.length, 3);
  });

  test('a prescription can only be dispensed once', async () => {
    const body = { items: [{ line: 1, quantity: 10 }, { line: 2, quantity: 1 }] };
    assert.equal((await call('POST', '/api/prescriptions/rx-1/dispense', receptionToken, body)).statusCode, 200);
    const again = await call('POST', '/api/prescriptions/rx-1/dispense', receptionToken, body);
    assert.equal(again.statusCode, 409);
    assert.equal(stock('m-napa'), 85, 'stock deducted only once');
  });

  test('two counters dispensing at the same moment deduct stock once', async () => {
    const body = { items: [{ line: 1, quantity: 10 }, { line: 2, quantity: 1 }] };
    const results = await Promise.all([1, 2, 3].map(() => call('POST', '/api/prescriptions/rx-1/dispense', receptionToken, body)));
    assert.equal(results.filter((r) => r.statusCode === 200).length, 1);
    assert.equal(stock('m-napa'), 85);
    assert.equal(stock('m-seclo'), 0);
  });

  test('if stock changes mid-dispense, everything is rolled back', async () => {
    // Someone restocks Seclo between the stock check and the deduction.
    const original = db.handler;
    let reads = 0;
    setTestDbHandler((table) => {
      const b = original(table);
      if (table === 'medicines') {
        const origUpdate = b.update;
        b.update = (payload) => {
          if (reads++ === 1) tables.medicines.find((m) => m.id === 'm-seclo').stock = 50; // concurrent change
          return origUpdate(payload);
        };
      }
      return b;
    });
    const res = await call('POST', '/api/prescriptions/rx-1/dispense', receptionToken, { items: [{ line: 1, quantity: 10 }, { line: 2, quantity: 1 }] });
    assert.equal(res.statusCode, 409);
    assert.match(res.json.error, /changed while dispensing/);
    assert.equal(stock('m-napa'), 100, 'Napa deduction rolled back');
    assert.equal(tables.prescriptions[0].status, 'pending', 'prescription released');
  });

  test('old-style status endpoint can no longer mark dispensed without deducting stock', async () => {
    const res = await call('PUT', '/api/prescriptions/rx-1/status', receptionToken, { status: 'dispensed' });
    assert.equal(res.statusCode, 400);
    assert.equal(tables.prescriptions[0].status, 'pending');
  });

  test('students and doctors cannot dispense; bad quantities are rejected', async () => {
    assert.equal((await call('POST', '/api/prescriptions/rx-1/dispense', studentToken, {})).statusCode, 403);
    assert.equal((await call('POST', '/api/prescriptions/rx-1/dispense', doctorToken, {})).statusCode, 403);
    const bad = await call('POST', '/api/prescriptions/rx-1/dispense', receptionToken, { items: [{ line: 0, quantity: -3 }] });
    assert.equal(bad.statusCode, 400);
    const missing = await call('POST', '/api/prescriptions/rx-404/dispense', receptionToken, {});
    assert.equal(missing.statusCode, 404);
  });
});
