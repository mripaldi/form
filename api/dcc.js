import { createSign } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const TARGET_SHEET_ID = '1CGIb5vjOnmMnU_Br_nUYlEmbDtQjeKHV8eX1szn92PA';
const SOURCE_TAB = 'DCC V2 SK';
const RESULT_TAB = 'DCC INPUT';
const PROJECT_TAB = 'Project MTG';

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
  const cariId = n => (meta.find(p => p.title.trim().toLowerCase() === n.toLowerCase()) || {}).sheetId;
  const range = (t, a) => encodeURIComponent(`'${t}'${a ? '!' + a : ''}`);
  return { panggil, cari, cariId, range };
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
  // Project MTG: A PIC, B TIMESTAMP, C DARI RAK, D SKU, E PRODUCT NAME, F QTY, G CATEGORY, H KE RAK, I STATUS, J Notes
  async getProject() {
    const s = await sheets();
    const tab = s.cari(PROJECT_TAB);
    if (!tab) throw new Error(`Tab "${PROJECT_TAB}" tidak ditemukan.`);
    const raw = (await s.panggil(`/values/${s.range(tab, 'A2:J')}?valueRenderOption=UNFORMATTED_VALUE`)).values || [];
    const teks = v => String(v ?? '').trim();
    const tasks = raw
      .map((r, i) => ({
        row: i + 2,
        pic: teks(r[0]),
        timestamp: teks(r[1]),
        dariRak: teks(r[2]).toUpperCase(),
        sku: teks(r[3]),
        name: teks(r[4]),
        qty: Number(r[5]) || 0,
        category: teks(r[6]),
        keRak: teks(r[7]).toUpperCase(),
        status: teks(r[8]).toUpperCase(),
        notes: teks(r[9])
      }))
      .filter(t => t.sku);
    return { tasks };
  },

  async submitProject({ pic, row, sku, dariRak, keRak, status, notes }) {
    const nama = String(pic ?? '').trim().replace(/\s+/g, ' ').slice(0, 50);
    if (!nama) throw new Error('Nama PIC wajib diisi.');
    const skuClean = String(sku ?? '').trim();
    const dari = String(dariRak ?? '').trim().toUpperCase();
    const ke = String(keRak ?? '').trim().toUpperCase();
    const st = status === 'KENDALA' ? 'KENDALA' : 'DONE';
    const catatan = String(notes ?? '').trim();
    if (!skuClean || !ke) throw new Error('SKU dan Ke Rak wajib diisi.');
    if (st === 'KENDALA' && !catatan) throw new Error('Isi Notes untuk menjelaskan kendalanya.');

    const s = await sheets();
    const tab = s.cari(PROJECT_TAB);
    if (!tab) throw new Error(`Tab "${PROJECT_TAB}" tidak ditemukan.`);
    const raw = (await s.panggil(`/values/${s.range(tab, 'C2:D')}?valueRenderOption=UNFORMATTED_VALUE`)).values || [];
    const cocok = r => r && String(r[0] ?? '').trim().toUpperCase() === dari && String(r[1] ?? '').trim() === skuClean;
    // Pakai nomor baris dari daftar; kalau sheet sudah bergeser, cari ulang berdasarkan rak + SKU
    let i = Number(row) - 2;
    if (!cocok(raw[i])) i = raw.findIndex(cocok);
    if (i < 0) throw new Error('Task tidak ditemukan di sheet. Muat ulang daftar.');
    const baris = i + 2;
    const ts = timestampWIB();

    await s.panggil(`/values/${s.range(tab, `A${baris}:B${baris}`)}?valueInputOption=RAW`, 'PUT', { values: [[nama, ts]] });
    await s.panggil(`/values/${s.range(tab, `H${baris}:J${baris}`)}?valueInputOption=RAW`, 'PUT', { values: [[ke, st, catatan]] });

    const ok = st === 'DONE';
    await s.panggil(':batchUpdate', 'POST', { requests: [{ repeatCell: {
      range: { sheetId: s.cariId(PROJECT_TAB), startRowIndex: baris - 1, endRowIndex: baris, startColumnIndex: 8, endColumnIndex: 9 },
      cell: { userEnteredFormat: {
        backgroundColor: ok ? { red: 0.73, green: 0.97, blue: 0.82 } : { red: 1, green: 0.8, blue: 0.83 },
        textFormat: { bold: true }
      } },
      fields: 'userEnteredFormat(backgroundColor,textFormat)'
    } }] });

    return { pic: nama, timestamp: ts, row: baris, status: st };
  },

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
      const resRaw = (await s.panggil(`/values/${s.range(resTab, 'A2:M')}?valueRenderOption=UNFORMATTED_VALUE`)).values || [];
      riwayat = resRaw
        .filter(r => r && String(r[2] ?? '').trim() !== '')
        .map(r => ({
          pic: String(r[0] ?? ''),
          timestamp: String(r[1] ?? ''),
          sku: String(r[2] ?? '').trim(),
          name: String(r[3] ?? '').trim(),
          sloc: String(r[4] ?? '').trim().toUpperCase(),
          systemAvailable: Number(r[5]) || 0,
          badQty: Number(r[6]) || 0,
          ldpQty: Number(r[7]) || 0,
          actualQty: Number(r[8]) || 0,
          salesQty: Number(r[9]) || 0,
          selisih: Number(r[10]) || 0,
          accuracy: String(r[11] ?? ''),
          validationLabel: String(r[12] ?? '')
        }))
        .reverse();
    }

    return { tasks, riwayat, dccStatus };
  },

  async submitDcc({ pic, sku, name, sloc, systemAvailable, actualQty, salesQty, badQty, ldpQty, slocAccuracy, validationLabel }) {
    const nama = String(pic ?? '').trim().replace(/\s+/g, ' ').slice(0, 50);
    if (!nama) throw new Error('Nama PIC wajib diisi.');
    const skuClean = String(sku ?? '').trim();
    const slocClean = String(sloc ?? '').trim().toUpperCase();
    if (!skuClean || !slocClean) throw new Error('SKU dan SLOC wajib diisi.');

    const sys = Number(systemAvailable) || 0;
    const act = Number(actualQty);
    if (!Number.isFinite(act) || act < 0) throw new Error('Actual (Qty Fisik) harus berupa angka >= 0.');
    const sales = Math.max(0, Number(salesQty) || 0);
    const bad = Math.max(0, Number(badQty) || 0);
    const ldp = Math.max(0, Number(ldpQty) || 0);
    const gap = act - sys;
    const acc = slocAccuracy === 'TIDAK SESUAI SLOC' ? 'TIDAK SESUAI SLOC' : 'SESUAI SLOC';
    const label = validationLabel === 'TIDAK ADA LABEL' ? 'TIDAK ADA LABEL' : 'ADA LABEL';
    const ts = timestampWIB();

    const s = await sheets();
    await pastikanTab(s, RESULT_TAB, [
      'PIC',
      'TIMESTAMP',
      'SKU',
      'SKU Name',
      'SLOC',
      'Available',
      'Bad Qty',
      'LDP Qty',
      'Actual',
      'Sales',
      'Gap',
      'Sloc Accuracy',
      'Validation Label'
    ]);

    const row = [nama, ts, skuClean, String(name ?? '').trim(), slocClean, sys, bad, ldp, act, sales, gap, acc, label];
    const appendRes = await s.panggil(`/values/${s.range(RESULT_TAB, 'A:M')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, 'POST', {
      values: [row]
    });

    const warnaSel = (sheetId, rowIdx, colIdx, hijau) => ({
      repeatCell: {
        range: { sheetId, startRowIndex: rowIdx - 1, endRowIndex: rowIdx, startColumnIndex: colIdx, endColumnIndex: colIdx + 1 },
        cell: {
          userEnteredFormat: {
            backgroundColor: hijau ? { red: 0.73, green: 0.97, blue: 0.82 } : { red: 1, green: 0.8, blue: 0.83 },
            textFormat: { bold: true, foregroundColor: hijau ? { red: 0.09, green: 0.4, blue: 0.2 } : { red: 0.62, green: 0.07, blue: 0.22 } }
          }
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat)'
      }
    });

    const colorRequests = [];
    const resSheetId = s.cariId(RESULT_TAB);
    const matchRes = String(appendRes.updates?.updatedRange || '').match(/![A-Z]+(\d+)/);
    if (resSheetId !== undefined && matchRes) {
      const rIdx = Number(matchRes[1]);
      colorRequests.push(
        warnaSel(resSheetId, rIdx, 11, acc === 'SESUAI SLOC'),
        warnaSel(resSheetId, rIdx, 12, label === 'ADA LABEL')
      );
    }

    // Update baris yang cocok di tab DCC V2 SK:
    // A:B = [PIC, TIMESTAMP], I:M = [Actual, Sales, Gap, Sloc Accuracy, Validation Label]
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
          values: [[nama, ts]]
        });
        await s.panggil(`/values/${s.range(srcTab, `G${updatedRow}:M${updatedRow}`)}?valueInputOption=RAW`, 'PUT', {
          values: [[bad, ldp, act, sales, gap, acc, label]]
        });
        const srcSheetId = s.cariId(SOURCE_TAB);
        if (srcSheetId !== undefined) {
          colorRequests.push(
            warnaSel(srcSheetId, updatedRow, 11, acc === 'SESUAI SLOC'),
            warnaSel(srcSheetId, updatedRow, 12, label === 'ADA LABEL')
          );
        }
      }
    }

    if (colorRequests.length) {
      await s.panggil(':batchUpdate', 'POST', { requests: colorRequests });
    }

    return { timestamp: ts, pic: nama, sku: skuClean, sloc: slocClean, actualQty: act, salesQty: sales, selisih: gap, acc, label, updatedRow };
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
