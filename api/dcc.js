import { createSign } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const TARGET_SHEET_ID = '1CGIb5vjOnmMnU_Br_nUYlEmbDtQjeKHV8eX1szn92PA';
const SOURCE_TAB = 'DCC V2 SK';
const RESULT_TAB = 'DCC INPUT';

let { GOOGLE_EMAIL, GOOGLE_PRIVATE_KEY } = process.env;
const mentah = (GOOGLE_PRIVATE_KEY || '').trim();
try {
  if (mentah.startsWith('{')) {
    const j = JSON.parse(mentah);
    GOOGLE_PRIVATE_KEY = j.private_key;
    GOOGLE_EMAIL = j.client_email;
  } else {
    GOOGLE_PRIVATE_KEY = mentah.replace(/^"|",?$/g, '');
  }
} catch {
  GOOGLE_PRIVATE_KEY = '';
}

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');

async function token() {
  if (!String(GOOGLE_PRIVATE_KEY).includes('BEGIN PRIVATE KEY')) {
    throw new Error('GOOGLE_PRIVATE_KEY belum diisi atau format salah.');
  }
  const t = Math.floor(Date.now() / 1000);
  const isi =
    b64({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    b64({
      iss: GOOGLE_EMAIL,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: 'https://oauth2.googleapis.com/token',
      iat: t,
      exp: t + 3600
    });
  const sig = createSign('RSA-SHA256')
    .update(isi)
    .sign(GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'), 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${isi}.${sig}`
    })
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('Login Google gagal: ' + (j.error_description || j.error));
  return j.access_token;
}

async function sheets(sheetId = TARGET_SHEET_ID) {
  const auth = 'Bearer ' + (await token());
  const panggil = async (path, method = 'GET', body) => {
    const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}${path}`, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `Google Sheets error ${r.status}`);
    return j;
  };
  const meta = (await panggil('?fields=sheets.properties(title,sheetId)')).sheets.map(s => s.properties);
  const judul = meta.map(p => p.title);
  const cari = n => judul.find(t => t.trim().toLowerCase() === n.toLowerCase());
  const range = (t, a) => encodeURIComponent(`'${t}'${a ? '!' + a : ''}`);
  return { panggil, cari, range };
}

async function pastikanTab(s, nama, header) {
  if (!s.cari(nama)) {
    await s.panggil(':batchUpdate', 'POST', { requests: [{ addSheet: { properties: { title: nama } } }] });
    await s.panggil(`/values/${s.range(nama, 'A1')}?valueInputOption=RAW`, 'PUT', { values: [header] });
  }
}

function timestampWIB() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(now);
  const get = t => parts.find(p => p.type === t)?.value || '00';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

const fungsi = {
  async getTasks() {
    const s = await sheets();
    const tab = s.cari(SOURCE_TAB);
    if (!tab) throw new Error(`Tab "${SOURCE_TAB}" tidak ditemukan.`);

    let dccStatus = 'TANPA_KONTROL';
    const ctrlTab = s.cari('DCC CONTROL');
    if (ctrlTab) {
      const ctrlRaw = (await s.panggil(`/values/${s.range(ctrlTab, 'A2:F')}?valueRenderOption=UNFORMATTED_VALUE`)).values || [];
      const ctrlRows = ctrlRaw.filter(r => r && String(r[0] ?? '').trim() !== '');
      if (ctrlRows.length) {
        dccStatus = String(ctrlRows[ctrlRows.length - 1][5] ?? '').trim().toUpperCase() || 'KOSONG';
      }
    }

    let tasks = [];
    if (dccStatus !== 'BACKUP' && dccStatus !== 'SELESAI') {
      const raw = (await s.panggil(`/values/${s.range(tab, 'C2:H')}?valueRenderOption=UNFORMATTED_VALUE`)).values || [];
      tasks = raw
        .filter(r => r && String(r[0] ?? '').trim() !== '')
        .map((r, idx) => ({
          row: idx + 2,
          sku: String(r[0] ?? '').trim(),
          name: String(r[1] ?? '').trim(),
          sloc: String(r[2] ?? '').trim().toUpperCase(),
          available: Number(r[3]) || 0,
          badQty: Number(r[4]) || 0,
          ldpQty: Number(r[5]) || 0
        }));
    }

    let riwayat = [];
    const resTab = s.cari(RESULT_TAB);
    if (resTab) {
      const resRaw = (await s.panggil(`/values/${s.range(resTab, 'A2:K')}?valueRenderOption=UNFORMATTED_VALUE`)).values || [];
      riwayat = resRaw
        .filter(r => r && String(r[2] ?? '').trim() !== '')
        .map(r => ({
          timestamp: String(r[0] ?? ''),
          pic: String(r[1] ?? ''),
          sku: String(r[2] ?? '').trim(),
          name: String(r[3] ?? '').trim(),
          sloc: String(r[4] ?? '').trim().toUpperCase(),
          systemAvailable: Number(r[5]) || 0,
          actualQty: Number(r[6]) || 0,
          selisih: Number(r[7]) || 0,
          badQty: Number(r[8]) || 0,
          ldpQty: Number(r[9]) || 0,
          catatan: String(r[10] ?? '')
        }))
        .reverse();
    }

    return { tasks, riwayat, dccStatus };
  },

  async submitDcc({ pic, sku, name, sloc, systemAvailable, actualQty, badQty, ldpQty, catatan }) {
    const email = String(pic ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@gmail\.com$/i.test(email)) {
      throw new Error('PIC harus menggunakan alamat Gmail yang valid (@gmail.com).');
    }
    const skuClean = String(sku ?? '').trim();
    const slocClean = String(sloc ?? '').trim().toUpperCase();
    if (!skuClean || !slocClean) throw new Error('SKU dan SLOC wajib diisi.');

    const sys = Number(systemAvailable) || 0;
    const act = Number(actualQty);
    if (!Number.isFinite(act) || act < 0) throw new Error('Qty Fisik harus berupa angka >= 0.');
    const bad = Math.max(0, Number(badQty) || 0);
    const ldp = Math.max(0, Number(ldpQty) || 0);
    const selisih = act - sys;
    const ts = timestampWIB();

    const s = await sheets();
    await pastikanTab(s, RESULT_TAB, [
      'Timestamp',
      'PIC',
      'SKU',
      'SKU Name',
      'SLOC',
      'System Available',
      'Actual Qty',
      'Selisih',
      'Bad Qty',
      'LDP Qty',
      'Catatan'
    ]);

    const row = [ts, email, skuClean, String(name ?? '').trim(), slocClean, sys, act, selisih, bad, ldp, String(catatan ?? '').trim()];
    await s.panggil(`/values/${s.range(RESULT_TAB, 'A:K')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, 'POST', {
      values: [row]
    });

    // Update juga baris yang cocok di tab DCC V2 SK: A:B = [Timestamp, PIC], I:M = [Actual Qty, Selisih, Bad Qty, LDP Qty, Catatan]
    const srcTab = s.cari(SOURCE_TAB);
    let updatedRow = null;
    if (srcTab) {
      const srcRows = (await s.panggil(`/values/${s.range(srcTab, 'C2:E')}?valueRenderOption=UNFORMATTED_VALUE`)).values || [];
      const idx = srcRows.findIndex(
        r => String(r[0] ?? '').trim() === skuClean && String(r[2] ?? '').trim().toUpperCase() === slocClean
      );
      if (idx >= 0) {
        updatedRow = idx + 2;
        await s.panggil(`/values/${s.range(srcTab, `A${updatedRow}:B${updatedRow}`)}?valueInputOption=RAW`, 'PUT', {
          values: [[ts, email]]
        });
        await s.panggil(`/values/${s.range(srcTab, `I${updatedRow}:M${updatedRow}`)}?valueInputOption=RAW`, 'PUT', {
          values: [[act, selisih, bad, ldp, String(catatan ?? '').trim()]]
        });
      }
    }

    return { timestamp: ts, pic: email, sku: skuClean, sloc: slocClean, actualQty: act, selisih, updatedRow };
  }
};

const balas = (res, isi, status = 200) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/octet-stream');
  res.setHeader('cache-control', 'no-store');
  res.end(gzipSync(JSON.stringify(isi)));
};

export default async function handler(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  if (req.method === 'GET') {
    const kurang = ['GOOGLE_EMAIL', 'GOOGLE_PRIVATE_KEY'].filter(k => !process.env[k]);
    res.statusCode = 200;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    return res.end(
      'DCC API aktif. ' + (kurang.length ? 'Belum diisi: ' + kurang.join(', ') : 'Environment variables siap.')
    );
  }

  if (req.method !== 'POST') {
    return balas(res, { error: 'Method tidak didukung: ' + req.method }, 405);
  }

  try {
    let body = req.body;
    if (!body) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      body = raw ? JSON.parse(raw) : {};
    } else if (typeof body === 'string') {
      body = JSON.parse(body);
    }
    const { fn, payload } = body || {};
    if (!Object.hasOwn(fungsi, fn)) return balas(res, { error: 'Perintah tidak dikenal' }, 400);
    return balas(res, { hasil: await fungsi[fn](payload || {}) });
  } catch (e) {
    return balas(res, { error: e.message }, 500);
  }
}
