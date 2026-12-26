'use strict';

const crypto = require('crypto');
const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const { Firestore } = require('@google-cloud/firestore');
const { google } = require('googleapis');

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// ENV: GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN (+ FIRESTORE_* already)
const MY_EMAIL = 'restinfootwholesale2024@gmail.com';
const WP_BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const WP_HOOK = 'https://api.restinfoot.com/webhook/gmail-hook.php';
const WP_WHATSAPP_HOOK = 'https://api.restinfoot.com/webhook/whatsapp-hook.php';
const WA_TOKEN = 'EAAHQm8ijZBd8BTPYEk73UcwtwWZAx6F3fZCERf0tDjCZC5DeyC9WWK099iPXXPeaizMoIq9fqiZCGlZCUJf02QH3JybkmcdOv17DIis3KVT5XKg020c9iZCX21gRIc8fsfVK6q6xjUB24T7mwY2iOE8wgWT8MZAlANEpo1RZAkXw8MDrBujNidcN9OoiRGepnYKyCrwZDZD';
const WA_VERIFY_TOKEN = '';

const firestore = new Firestore({
  projectId: process.env.FIRESTORE_PROJECT_ID,
  credentials: {
    type: 'service_account',
    project_id: process.env.FIRESTORE_PROJECT_ID,
    client_email: process.env.FIRESTORE_CLIENT_EMAIL,
    private_key: String(process.env.FIRESTORE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  },
});

const fcmAuth = new google.auth.GoogleAuth({
  credentials: {
    type: 'service_account',
    project_id: process.env.FIRESTORE_PROJECT_ID,
    client_email: process.env.FIRESTORE_CLIENT_EMAIL,
    private_key: String(process.env.FIRESTORE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  },
  projectId: process.env.FIRESTORE_PROJECT_ID,
  scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
});

app.post('/webhook', async (req, res) => {
  try {
    const phoneNo = String(req.body.phone_no || '').replace(/\D+/g, '');
    const smsTo = String(req.body.sms_to || '').trim();
    const smsBody = String(req.body.sms_body || '').trim();
    if (phoneNo && smsTo && smsBody) {
      await firestore.collection('users').doc(phoneNo).collection('sendmsg').doc('send').set({
        SmsBody: smsBody,
        SmsTo: smsTo,
        send: 'yes',
      });
    }
    return res.status(200).json({ success: true, message: 'Webhook processed successfully' });
  } catch (error) {
    return res.status(200).json({ success: false, message: 'Internal Server Error', error: error.message });
  }
});

app.get('/challenge', async (req, res) => {
  try {
    const out = await solveAltchaToken();
    return res.status(200).json(out);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

async function solveAltchaToken() {
  const response = await fetch('https://altcha-api.xbees.in/v1/challenge', {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
  });
  const data = await response.json();
  if (!response.ok) {
    const err = new Error('Challenge HTTP ' + response.status);
    err.data = data;
    throw err;
  }
  if (!data || !data.challenge || !data.salt) {
    throw new Error('Invalid challenge response');
  }

  const challenge = String(data.challenge);
  const salt = String(data.salt);
  const max = Number(data.maxnumber) > 0 ? Number(data.maxnumber) : 100000;
  const algoRaw = String(data.algorithm || 'SHA-256').toUpperCase();
  const algo = algoRaw === 'SHA-1' ? 'sha1' : algoRaw === 'SHA-512' ? 'sha512' : 'sha256';
  const start = Date.now();
  let number = null;
  for (let n = 0; n <= max; n++) {
    if (crypto.createHash(algo).update(salt + String(n)).digest('hex') === challenge) {
      number = n;
      break;
    }
  }
  if (number === null) throw new Error('Could not solve challenge');
  const payload = {
    algorithm: data.algorithm || 'SHA-256',
    challenge,
    number,
    salt,
    signature: data.signature || '',
    took: Math.max(1, Date.now() - start),
  };
  return {
    success: true,
    token: Buffer.from(JSON.stringify(payload)).toString('base64'),
    number: payload.number,
    took: payload.took,
    payload,
    challenge: data,
  };
}

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'OK', timestamp: new Date().toISOString() });
});

/**
 * Store chat message → Firestore
 * POST /storechat
 * body: { doc_id|firestore_doc_id, history_id, msg, url, send_id, send_type, date_time|created_at }
 * path: app_chat/{docId}/chat/{history_id}
 */
app.post('/storechat', async (req, res) => {
  try {
    const b = req.body || {};
    const docId = String(b.doc_id || b.firestore_doc_id || b.docId || '').trim();
    const historyId = b.history_id != null ? Number(b.history_id) : NaN;
    if (!docId || !Number.isFinite(historyId) || historyId <= 0) {
      return res.status(400).json({ success: false, message: 'doc_id and history_id required' });
    }

    const dt = String(b.date_time || b.created_at || b.updated_at || '').trim();
    const row = {
      history_id: historyId,
      msg: b.msg != null ? String(b.msg) : '',
      url: b.url != null ? String(b.url) : '',
      send_id: String(b.send_id != null ? b.send_id : ''),
      send_type: b.send_type != null ? String(b.send_type) : 'admin',
      date_time: dt,
    };
    if (dt) {
      row.created_at = dt;
      row.updated_at = dt;
    }

    const hid = String(historyId);
    await firestore.collection('app_chat').doc(docId).collection('chat').doc(hid).set(row, { merge: true });

    return res.status(200).json({ success: true, doc_id: docId, history_id: historyId });
  } catch (error) {
    console.error('[storechat] error', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

const WP_DELHIVERY_HOOK = 'https://api.restinfoot.com/webhook/delhivery-hook.php';

/** Same as appcron copy: status + tracking_states + edd */
async function delhiveryFetchAwb(awb) {
  const url = 'https://dlv-api.delhivery.com/v3/unified-tracking?wbn=' + encodeURIComponent(awb);
  const res = await fetch(url, {
    method: 'GET',
    headers: { origin: 'https://www.delhivery.com', Accept: 'application/json' },
  });
  const data = await res.json().catch(() => null);
  if (!data || !data.data || !data.data[0] || (!data.data[0].status && !data.data[0].hqStatus)) {
    return { awb, status: '', tracking_states: [], edd: '', error: 'Invalid API response' };
  }
  const row = data.data[0];
  let status = String(
    (row.status && typeof row.status === 'object' && row.status.status) ||
    (typeof row.status === 'string' && row.status) ||
    ''
  ).trim();

  if (!status && row.hqStatus) {
    status = String(row.hqStatus).trim();
  }


  return {
    awb,
    status,
    tracking_states: Array.isArray(row.trackingStates) ? row.trackingStates : [],
    edd: String(row.promiseDeliveryDate || ''),
  };
}

/**
 * Cron → turant response, tracking + WP webhook background mein
 */
async function delhiveryTrackingJob(ordersIn, type) {
  console.log('[dehlivery_tracking] bg start', type, 'orders=', ordersIn.length);
  const out = [];
  for (const row of ordersIn) {
    if (!row || typeof row !== 'object') continue;
    const orderId = String(row.order_id || '').trim();
    let awbs = Array.isArray(row.awb) ? row.awb : Array.isArray(row.awbs) ? row.awbs : [];
    awbs = awbs.map((a) => String(a || '').trim()).filter(Boolean);
    if (!orderId || !awbs.length) continue;

    const awbResults = [];
    for (const awb of awbs) {
      try {
        awbResults.push(await delhiveryFetchAwb(awb));
      } catch (e) {
        awbResults.push({
          awb,
          status: '',
          tracking_states: [],
          edd: '',
          error: e.message || 'fetch failed',
        });
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    out.push({ order_id: orderId, awbs: awbResults });
  }

  if (!out.length) {
    console.log('[dehlivery_tracking] bg nothing to post', type);
    return;
  }

  const wpRes = await fetch(WP_DELHIVERY_HOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': WP_BROWSER_UA },
    body: JSON.stringify({ orders: out, type }),
  });
  const wpBody = (await wpRes.text()).slice(0, 300);
  console.log('[dehlivery_tracking] bg done', type, 'tracked=', out.length, 'wp', wpRes.status, wpBody);
}

function runInBackground(promise) {
  const p = Promise.resolve(promise).catch((err) => {
    console.error('[bg] error', err && err.message ? err.message : err);
  });
  try {
    // Vercel: response ke baad process alive rakho
    const { waitUntil } = require('@vercel/functions');
    if (typeof waitUntil === 'function') {
      waitUntil(p);
      return;
    }
  } catch (_) { }
  // Local / long-running node
}

app.post('/dehlivery_tracking', (req, res) => {
  const body = req.body || {};
  const ordersIn = Array.isArray(body.orders) ? body.orders : [];
  const type = String(body.type || 'b2c');

  // Turant response — tracking baad mein
  res.status(200).json({
    success: true,
    message: 'accepted',
    count: ordersIn.length,
    type,
  });

  runInBackground(delhiveryTrackingJob(ordersIn, type));
});

const WP_AMAZON_HOOK = 'https://api.restinfoot.com/webhook/amazon-hook.php';
const WP_XPRESSBEE_HOOK = 'https://api.restinfoot.com/webhook/xpressbee-hook.php';

/** Same as appcron copy amazon_api_get_tracker_status → status + edd */
function amazonParseJsonMaybe(val) {
  if (val == null) return null;
  if (typeof val === 'object') return val;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch (_) {
      return null;
    }
  }
  return null;
}

function amazonPickEddFromMeta(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return '';
  // expectedDeliveryDate first, else promisedDeliveryDate (same as PHP)
  const expected = String(
    (meta.expectedDeliveryDate && (meta.expectedDeliveryDate.date || meta.expectedDeliveryDate.dateString)) || ''
  ).trim();
  if (expected) return expected;
  return String(
    (meta.promisedDeliveryDate && (meta.promisedDeliveryDate.date || meta.promisedDeliveryDate.dateString)) || ''
  ).trim();
}

async function amazonFetchAwb(awb) {
  const url = 'https://track.amazon.in/api/tracker/' + encodeURIComponent(awb);
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Accept: 'application/json',
      Origin: 'https://track.amazon.in',
    },
  });
  const data = await res.json().catch(() => null);
  if (!data || data.eventHistory == null) {
    return { awb, status: '', edd: '', error: 'Invalid response' };
  }

  const eventHistory = amazonParseJsonMaybe(data.eventHistory);
  if (!eventHistory || typeof eventHistory !== 'object') {
    return { awb, status: '', edd: '', error: 'Could not parse eventHistory' };
  }

  const summaryStatus = String((eventHistory.summary && eventHistory.summary.status) || '').trim();
  const events = Array.isArray(eventHistory.eventHistory) ? eventHistory.eventHistory : [];

  // EDD: progressTracker.summary.metadata OR eventHistory.summary.metadata
  // NOTE: metadata is OBJECT (not array) — PHP is_array() true for assoc, JS Array.isArray false
  let progress = amazonParseJsonMaybe(data.progressTracker);
  if (!progress) {
    progress = amazonParseJsonMaybe(eventHistory.progressTracker);
  }

  let promised = '';
  const metaBlocks = [];
  if (progress && progress.summary && progress.summary.metadata && typeof progress.summary.metadata === 'object') {
    metaBlocks.push(progress.summary.metadata);
  }
  if (eventHistory.summary && eventHistory.summary.metadata && typeof eventHistory.summary.metadata === 'object') {
    metaBlocks.push(eventHistory.summary.metadata);
  }
  for (const meta of metaBlocks) {
    const edd = amazonPickEddFromMeta(meta);
    if (edd) {
      promised = edd;
      break;
    }
  }

  let resolved = summaryStatus;
  if (events.length) {
    const last = events[events.length - 1];
    const localisedId = String((last && last.statusSummary && last.statusSummary.localisedStringId) || '');
    const summaryInTransitOrOfd = ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'OFD'].includes(summaryStatus);
    if (localisedId === 'swa_rex_arrived_at_final_hub' && summaryInTransitOrOfd) {
      resolved = 'REACH_DEST_FINAL_HUB';
    }
  }

  return { awb, status: resolved, edd: promised };
}

async function amazonTrackingJob(ordersIn) {
  console.log('[amazon-tracking] bg start orders=', ordersIn.length);
  const out = [];
  for (const row of ordersIn) {
    if (!row || typeof row !== 'object') continue;
    const orderId = String(row.order_id || '').trim();
    let awbs = Array.isArray(row.awb) ? row.awb : Array.isArray(row.awbs) ? row.awbs : [];
    awbs = awbs.map((a) => String(a || '').trim()).filter(Boolean);
    if (!orderId || !awbs.length) continue;

    const awbResults = [];
    for (const awb of awbs) {
      try {
        awbResults.push(await amazonFetchAwb(awb));
      } catch (e) {
        awbResults.push({ awb, status: '', edd: '', error: e.message || 'fetch failed' });
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    out.push({ order_id: orderId, awbs: awbResults });
  }

  if (!out.length) {
    console.log('[amazon-tracking] bg nothing to post');
    return;
  }

  const wpRes = await fetch(WP_AMAZON_HOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': WP_BROWSER_UA },
    body: JSON.stringify({ orders: out }),
  });
  console.log('[amazon-tracking] bg done tracked=', out.length, 'wp', wpRes.status, (await wpRes.text()).slice(0, 300));
}

app.post('/amazon-tracking', (req, res) => {
  const ordersIn = Array.isArray((req.body || {}).orders) ? req.body.orders : [];
  res.status(200).json({
    success: true,
    message: 'accepted',
    count: ordersIn.length,
  });
  runInBackground(amazonTrackingJob(ordersIn));
});

/** Same as appcron copy xpressbee_api → status + edd */
async function xpressbeeFetchAwb(awb, token) {
  const res = await fetch('https://www.xpressbees.com/api/tracking', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ awbNo: awb, altchaPayload: token }),
  });
  const raw = await res.text();
  if (res.status < 200 || res.status >= 300) {
    return { awb, status: '', edd: '', error: 'HTTP ' + res.status + ': ' + raw.slice(0, 200) };
  }
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (_) {
    return { awb, status: '', edd: '', error: 'Invalid JSON' };
  }

  let status = '';
  let edd = '';
  if (data && data.domestic && data.domestic[0]) {
    status = String(data.domestic[0].status || '');
    edd = String(data.domestic[0].EDD || data.domestic[0].edd || '');
  } else if (data && data.international && data.international[0]) {
    status = String(data.international[0].status || '');
    edd = String(data.international[0].EDD || data.international[0].edd || '');
  }
  return { awb, status, edd };
}

async function xpressbeeTrackingJob(ordersIn) {
  console.log('[xpressbee-tracking] bg start orders=', ordersIn.length);
  const ch = await solveAltchaToken();
  const token = String(ch.token || '');
  if (!token) {
    console.error('[xpressbee-tracking] bg no altcha token');
    return;
  }

  const out = [];
  for (const row of ordersIn) {
    if (!row || typeof row !== 'object') continue;
    const orderId = String(row.order_id || '').trim();
    let awbs = Array.isArray(row.awb) ? row.awb : Array.isArray(row.awbs) ? row.awbs : [];
    awbs = awbs.map((a) => String(a || '').trim()).filter(Boolean);
    if (!orderId || !awbs.length) continue;

    const awbResults = [];
    for (const awb of awbs) {
      try {
        awbResults.push(await xpressbeeFetchAwb(awb, token));
      } catch (e) {
        awbResults.push({ awb, status: '', edd: '', error: e.message || 'fetch failed' });
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    out.push({ order_id: orderId, awbs: awbResults });
  }

  if (!out.length) {
    console.log('[xpressbee-tracking] bg nothing to post');
    return;
  }

  const wpRes = await fetch(WP_XPRESSBEE_HOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': WP_BROWSER_UA },
    body: JSON.stringify({ orders: out }),
  });
  console.log('[xpressbee-tracking] bg done tracked=', out.length, 'wp', wpRes.status, (await wpRes.text()).slice(0, 300));
}

app.post('/xpressbee-tracking', (req, res) => {
  const ordersIn = Array.isArray((req.body || {}).orders) ? req.body.orders : [];
  res.status(200).json({
    success: true,
    message: 'accepted',
    count: ordersIn.length,
  });
  runInBackground(xpressbeeTrackingJob(ordersIn));
});

// ==================== TCI Express Tracking ====================
const WP_TCI_HOOK = process.env.WP_TCI_HOOK || 'https://api.restinfoot.com/webhook/tci-hook.php';

async function tciFetchAwb(awb) {
  const cleanAwb = String(awb || '').trim();
  const xmlRequest = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <getConsignmentResponseMessage xmlns="http://www.tciexpress.in/">
      <pConsignmentNumber>${cleanAwb}</pConsignmentNumber>
      <pUserProfile>
        <UserID>BTFPA1335M</UserID>
        <Password>WRV90YK</Password>
      </pUserProfile>
    </getConsignmentResponseMessage>
  </soap:Body>
</soap:Envelope>`;

  const res = await fetch('https://customerapi.tciexpress.in/ServiceEnquire.asmx', {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      'SOAPAction': 'http://www.tciexpress.in/getConsignmentResponseMessage',
    },
    body: xmlRequest,
  });

  const xmlText = await res.text();
  if (!res.ok || !xmlText) {
    return { awb: cleanAwb, status: '', event_code: '', event_description: '', error: 'HTTP ' + res.status };
  }

  // Parse <Consignment ... /> attributes
  const match = xmlText.match(/<Consignment\s+([^>]+)\/?>/i);
  if (!match) {
    return { awb: cleanAwb, status: '', event_code: '', event_description: '', error: 'Consignment not found' };
  }

  const attrStr = match[1];
  const attrs = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = attrRegex.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }

  const eventCode = String(attrs.LastEventCode || '').trim();
  const eventDesc = String(attrs.LastEventDescription || '').trim();
  const edd = String(attrs.ExpectedDeliveryDate || attrs.EDD || attrs.DeliveryDate || '').trim();

  return {
    awb: cleanAwb,
    status: eventCode,
    event_code: eventCode,
    event_description: eventDesc,
    edd: edd,
  };
}

async function tciTrackingJob(ordersIn) {
  console.log('[tci-tracking] bg start orders=', ordersIn.length);
  const out = [];
  for (const row of ordersIn) {
    if (!row || typeof row !== 'object') continue;
    const orderId = String(row.order_id || '').trim();
    let awbs = Array.isArray(row.awb) ? row.awb : Array.isArray(row.awbs) ? row.awbs : [];
    awbs = awbs.map((a) => String(a || '').trim()).filter(Boolean);
    if (!orderId || !awbs.length) continue;

    const awbResults = [];
    for (const awb of awbs) {
      try {
        awbResults.push(await tciFetchAwb(awb));
      } catch (e) {
        awbResults.push({ awb, status: '', event_code: '', event_description: '', error: e.message || 'fetch failed' });
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    out.push({ order_id: orderId, awbs: awbResults });
  }

  if (!out.length) {
    console.log('[tci-tracking] bg nothing to post');
    return;
  }

  const wpRes = await fetch(WP_TCI_HOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': WP_BROWSER_UA },
    body: JSON.stringify({ orders: out }),
  });
  console.log('[tci-tracking] bg done tracked=', out.length, 'wp', wpRes.status, (await wpRes.text()).slice(0, 300));
}

app.post(['/tci-tracking', '/tci_tracking'], (req, res) => {
  const ordersIn = Array.isArray((req.body || {}).orders) ? req.body.orders : [];
  res.status(200).json({
    success: true,
    message: 'accepted',
    count: ordersIn.length,
  });
  runInBackground(tciTrackingJob(ordersIn));
});

// ==================== Ekart Tracking ====================
const WP_EKART_HOOK = process.env.WP_EKART_HOOK || 'https://api.restinfoot.com/webhook/ekart-hook.php';

let cachedEkartToken = null;
let cachedEkartTokenExpiry = 0;

async function getEkartToken(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedEkartToken && cachedEkartTokenExpiry > now) {
    return cachedEkartToken;
  }
  const res = await fetch('https://staging.ekartlogistics.com/auth/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'HTTP_X_MERCHANT_CODE': 'FOT',
      'Authorization': 'Basic cmVzdGluZm9vdHNmb3Q6ZHVtbXlLZXk=',
    },
    body: '',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Ekart token error HTTP ${res.status}: ${text}`);
  }
  const data = await res.json().catch(() => null);
  let token = (data && (data.Authorization || data.accessToken || data.token)) || '';
  if (!token) {
    throw new Error('Ekart auth token not found in response');
  }
  cachedEkartToken = token;
  // Cache for 6 hours
  cachedEkartTokenExpiry = now + 6 * 60 * 60 * 1000;
  return token;
}

async function ekartFetchTracking(trackingIds) {
  if (!Array.isArray(trackingIds) || !trackingIds.length) return {};

  let token = await getEkartToken();
  const makeRequest = async (authToken) => {
    const authHeader = authToken.startsWith('Bearer ') || authToken.startsWith('Basic ')
      ? authToken
      : `Bearer ${authToken}`;
    return await fetch('https://api.ekartlogistics.com/shipments/large/track', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'HTTP_X_MERCHANT_CODE': 'FOT',
        'Authorization': authHeader,
      },
      body: JSON.stringify({ tracking_ids: trackingIds }),
    });
  };

  let res = await makeRequest(token);
  if (res.status === 401 || res.status === 403) {
    console.log('[ekart-tracking] token expired/invalid, refreshing...');
    token = await getEkartToken(true);
    res = await makeRequest(token);
  }

  const raw = await res.text();
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status}: ${raw.slice(0, 200)}`);
  }

  try {
    return raw ? JSON.parse(raw) : {};
  } catch (_) {
    throw new Error('Invalid JSON from Ekart tracking API');
  }
}

async function ekartTrackingJob(ordersIn) {
  console.log('[ekart-tracking] start orders=', ordersIn.length);
  const out = [];

  for (const row of ordersIn) {
    if (!row || typeof row !== 'object') continue;
    const orderId = String(row.order_id || '').trim();

    let awbs = [];
    if (Array.isArray(row.awb)) {
      awbs = row.awb;
    } else if (Array.isArray(row.awbs)) {
      awbs = row.awbs;
    } else if (typeof row.awb === 'string') {
      awbs = row.awb.split(',');
    } else if (typeof row.awbs === 'string') {
      awbs = row.awbs.split(',');
    }
    awbs = awbs.map((a) => String(a || '').trim()).filter(Boolean);
    if (!orderId || !awbs.length) continue;

    const awbResults = [];
    try {
      const trackDataMap = await ekartFetchTracking(awbs);
      for (const awb of awbs) {
        const item = trackDataMap[awb] || trackDataMap[awb.toUpperCase()] || trackDataMap[awb.toLowerCase()] || null;
        if (!item) {
          awbResults.push({ awb, status: '', edd: '', error: 'AWB not found in Ekart tracking response' });
          continue;
        }

        const status = String(item.status || '').trim();
        let edd = '';
        if (Array.isArray(item.shipments) && item.shipments.length > 0) {
          edd = String(item.shipments[0].expected_delivery_date || item.shipments[0].expectedDeliveryDate || '').trim();
        } else if (item.expected_delivery_date) {
          edd = String(item.expected_delivery_date).trim();
        }

        awbResults.push({
          awb,
          status,
          edd,
          history: (Array.isArray(item.shipments) && item.shipments[0] && Array.isArray(item.shipments[0].history))
            ? item.shipments[0].history
            : [],
        });
      }
    } catch (e) {
      console.error('[ekart-tracking] error for order', orderId, e.message);
      for (const awb of awbs) {
        awbResults.push({ awb, status: '', edd: '', error: e.message || 'fetch failed' });
      }
    }

    out.push({ order_id: orderId, awbs: awbResults });
    await new Promise((r) => setTimeout(r, 200));
  }

  if (!out.length) {
    console.log('[ekart-tracking] nothing to post');
    return out;
  }

  try {
    const wpRes = await fetch(WP_EKART_HOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': WP_BROWSER_UA },
      body: JSON.stringify({ orders: out }),
    });
    console.log('[ekart-tracking] WP hook status', wpRes.status, (await wpRes.text()).slice(0, 300));
  } catch (err) {
    console.log('[ekart-tracking] WP hook notice:', err.message);
  }

  return out;
}

app.post(['/ekart-tracking', '/ekart_tracking'], async (req, res) => {
  const body = req.body || {};
  let ordersIn = Array.isArray(body.orders) ? body.orders : [];
  if (!ordersIn.length && (body.tracking_ids || body.awb || body.awbs)) {
    const singleAwbs = Array.isArray(body.tracking_ids)
      ? body.tracking_ids
      : (body.awb || body.awbs);
    ordersIn = [{ order_id: body.order_id || 'manual', awb: singleAwbs }];
  }

  const isSync = Boolean(body.sync || req.query.sync === '1' || req.query.sync === 'true');

  if (isSync) {
    try {
      const out = await ekartTrackingJob(ordersIn);
      return res.status(200).json({
        success: true,
        count: out.length,
        orders: out,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err.message,
      });
    }
  }

  res.status(200).json({
    success: true,
    message: 'accepted',
    count: ordersIn.length,
  });
  runInBackground(ekartTrackingJob(ordersIn));
});

const WP_SEND_MAIL_HOOK = 'https://api.restinfoot.com/webhook/send-mail-hook.php';
const MAIL_FROM_NAME = 'vivek agarwal';

function getGmailClient() {
  const oauth2 = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET
  );
  oauth2.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  return google.gmail({ version: 'v1', auth: oauth2 });
}

function parseMailList(raw) {
  const out = [];
  for (const part of String(raw || '').split(/[,;]+/)) {
    const e = part.trim().toLowerCase();
    if (e && e.includes('@')) out.push(e);
  }
  return [...new Set(out)];
}

function encodeMailHeader(v) {
  const s = String(v || '');
  return /[^\x20-\x7E]/.test(s) ? '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=' : s;
}

function toBase64Url(data) {
  return Buffer.from(data)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function gmailHdr(headers, name) {
  const n = String(name || '').toLowerCase();
  for (const h of headers || []) {
    if (String(h.name || '').toLowerCase() === n) return String(h.value || '');
  }
  return '';
}

function parseHeaderParam(hdrVal, paramName) {
  const s = String(hdrVal || '');
  const re = new RegExp(paramName + '\\*?=\\s*(?:"([^"]*)"|([^;\\r\\n]+))', 'i');
  const m = s.match(re);
  if (!m) return '';
  let val = (m[1] != null ? m[1] : m[2] || '').trim();
  if (/^utf-8''/i.test(val)) {
    try {
      val = decodeURIComponent(val.replace(/^utf-8''/i, ''));
    } catch (_) { }
  }
  return val;
}

function extractGmailParts(payload) {
  let html = '';
  let plain = '';
  const atts = [];

  const walk = (part) => {
    if (!part) return;
    const mime = String(part.mimeType || '').toLowerCase();
    const headers = Array.isArray(part.headers) ? part.headers : [];
    const cidRaw = gmailHdr(headers, 'Content-ID') || gmailHdr(headers, 'X-Attachment-Id');
    const cleanCid = cidRaw.replace(/^<|>$/g, '').trim();
    const disp = gmailHdr(headers, 'Content-Disposition');
    const ct = gmailHdr(headers, 'Content-Type');
    const dispName = parseHeaderParam(disp, 'filename');
    const ctName = parseHeaderParam(ct, 'name');
    const fn = String(part.filename || dispName || ctName || '').trim();
    const attId = String((part.body && part.body.attachmentId) || '');
    const isMultipart = mime.startsWith('multipart/');
    const isAttachment = !isMultipart && Boolean(
      fn ||
      attId ||
      cleanCid ||
      /^attachment\b/i.test(disp.trim()) ||
      (mime && mime !== 'text/plain' && mime !== 'text/html')
    );

    if (!isAttachment && part.body && part.body.data) {
      let s = String(part.body.data).replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      const text = Buffer.from(s, 'base64').toString('utf8');
      if (mime === 'text/html') html = html ? (html + '<br>' + text) : text;
      if (mime === 'text/plain') plain = plain ? (plain + '\n' + text) : text;
    }

    if (isAttachment) {
      const fallbackName = mime === 'text/csv' ? 'attachment.csv' : 'attachment';
      atts.push({
        id: attId,
        filename: fn || cleanCid || fallbackName,
        mimeType: part.mimeType || 'application/octet-stream',
        size: Number((part.body && part.body.size) || 0),
        cid: cleanCid,
      });
    }

    for (const p of part.parts || []) walk(p);
  };

  walk(payload);
  return { html, plain, atts };
}

/**
 * One mail via Gmail API (new | reply). Same idea as PHP send_mail_dispatch.
 */
async function sendOneGmail(gmail, row) {
  const orderId = String(row.order_id || '').trim();
  const toList = parseMailList(row.to);
  const ccList = parseMailList(row.cc);
  const bccList = parseMailList(row.bcc);
  const subject = String(row.subject || '').trim();
  const body = String(row.body || '');
  let mailType = String(row.mail_type || 'new').toLowerCase();
  if (!['new', 'reply', 'forward'].includes(mailType)) mailType = 'new';
  let threadId = String(row.thread_id || '').trim();
  const courier = String(row.courier || '').trim();
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
  const irt = String(row.in_reply_to || '').trim();
  const refs = String(row.references || '').trim();

  const base = {
    order_id: orderId,
    order_ids: Array.isArray(row.order_ids) ? row.order_ids : [],
    courier,
    meta,
    mail_type: mailType,
    subject,
    body,
    mail_to: toList.join(', '),
    mail_cc: ccList.join(', '),
    mail_bcc: bccList.join(', '),
    mail_from: MY_EMAIL,
  };

  if (!orderId || !toList.length || !subject || !body.replace(/<[^>]*>/g, '').trim()) {
    return { ...base, ok: false, thread_id: threadId, msg_id: '', rfc_message_id: '', attachments: [], attachments_json: '[]', error: 'order_id/to/subject/body required' };
  }

  const hdr = [
    'From: ' + encodeMailHeader(MAIL_FROM_NAME) + ' <' + MY_EMAIL + '>',
    'To: ' + toList.join(', '),
    'Subject: ' + encodeMailHeader(subject),
    'MIME-Version: 1.0',
  ];
  if (ccList.length) hdr.push('Cc: ' + ccList.join(', '));
  if (bccList.length) hdr.push('Bcc: ' + bccList.join(', '));
  if (irt) {
    hdr.push('In-Reply-To: ' + irt);
    hdr.push('References: ' + (refs || irt));
  }
  const wrapB64 = (s) => (s.match(/.{1,76}/g) || [s]).join('\r\n');
  const b64body = Buffer.from(body, 'utf8').toString('base64');
  const atts = (Array.isArray(row.attachments) ? row.attachments : [])
    .filter((a) => a && typeof a === 'object' && a.content != null && String(a.content) !== '');
  const attMetaFallback = [];

  let raw = '';
  if (atts.length > 0) {
    const boundary = 'mix_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
    hdr.push('Content-Type: multipart/mixed; boundary="' + boundary + '"');
    const parts = [
      '--' + boundary + '\r\n' +
      'Content-Type: text/html; charset=UTF-8\r\n' +
      'Content-Transfer-Encoding: base64\r\n\r\n' +
      wrapB64(b64body),
    ];
    for (const att of atts) {
      const fname = String(att.filename || att.name || 'attachment').replace(/["\r\n]/g, '') || 'attachment';
      const mime = String(att.contentType || att.mimeType || att.type || 'application/octet-stream').replace(/[\r\n]/g, '') || 'application/octet-stream';
      const attB64 = String(att.encoding || '').toLowerCase() === 'base64'
        ? String(att.content).replace(/\s+/g, '')
        : Buffer.from(String(att.content), 'utf8').toString('base64');
      attMetaFallback.push({
        id: '',
        filename: fname,
        mimeType: mime,
        size: Buffer.from(attB64, 'base64').length,
        cid: '',
      });
      parts.push(
        '--' + boundary + '\r\n' +
        'Content-Type: ' + mime + '; name="' + fname + '"\r\n' +
        'Content-Disposition: attachment; filename="' + fname + '"\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        wrapB64(attB64)
      );
    }
    parts.push('--' + boundary + '--');
    raw = hdr.join('\r\n') + '\r\n\r\n' + parts.join('\r\n');
  } else {
    hdr.push('Content-Type: text/html; charset=UTF-8');
    hdr.push('Content-Transfer-Encoding: base64');
    raw = hdr.join('\r\n') + '\r\n\r\n' + wrapB64(b64body);
  }

  const payload = { raw: toBase64Url(raw) };
  if (mailType === 'reply' && threadId) payload.threadId = threadId;

  const sent = await gmail.users.messages.send({ userId: 'me', requestBody: payload });
  const msgId = String((sent.data && sent.data.id) || '');
  threadId = String((sent.data && sent.data.threadId) || threadId);
  if (!msgId) {
    return { ...base, ok: false, thread_id: threadId, msg_id: '', rfc_message_id: '', attachments: [], attachments_json: '[]', error: 'No message id from Gmail' };
  }

  let rfc = '';
  let sentAtts = [];
  try {
    const full = await gmail.users.messages.get({ userId: 'me', id: msgId, format: 'full' });
    const headers = (full.data && full.data.payload && full.data.payload.headers) || [];
    rfc = gmailHdr(headers, 'Message-ID');
    sentAtts = extractGmailParts(full.data && full.data.payload).atts;
  } catch (_) { }

  const finalAtts = sentAtts.length ? sentAtts : attMetaFallback;

  return {
    ...base,
    ok: true,
    thread_id: threadId,
    msg_id: msgId,
    rfc_message_id: rfc,
    attachments: finalAtts,
    attachments_json: JSON.stringify(finalAtts),
    error: '',
  };
}

/**
 * Cron → turant accept; Gmail send + WP webhook background
 * body.orders[]: order_id, to, cc, bcc, subject, body, mail_type, thread_id, courier, meta
 */
async function sendMailJob(ordersIn, type) {
  console.log('[send_mail] bg start', type, 'orders=', ordersIn.length);
  const gmail = getGmailClient();
  const out = [];
  for (const row of ordersIn) {
    if (!row || typeof row !== 'object') continue;
    try {
      out.push(await sendOneGmail(gmail, row));
    } catch (e) {
      out.push({
        order_id: String(row.order_id || '').trim(),
        order_ids: Array.isArray(row.order_ids) ? row.order_ids : [],
        ok: false,
        thread_id: String(row.thread_id || ''),
        msg_id: '',
        rfc_message_id: '',
        courier: String(row.courier || ''),
        meta: row.meta && typeof row.meta === 'object' ? row.meta : {},
        mail_type: String(row.mail_type || 'new'),
        subject: String(row.subject || ''),
        body: String(row.body || ''),
        mail_to: String(row.to || ''),
        mail_cc: String(row.cc || ''),
        mail_bcc: String(row.bcc || ''),
        mail_from: MY_EMAIL,
        attachments: [],
        attachments_json: '[]',
        error: e.message || 'send failed',
      });
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  if (!out.length) {
    console.log('[send_mail] bg nothing to post', type);
    return;
  }

  const wpRes = await fetch(WP_SEND_MAIL_HOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': WP_BROWSER_UA },
    body: JSON.stringify({ orders: out, type }),
  });
  const wpBody = (await wpRes.text()).slice(0, 300);
  console.log('[send_mail] bg done', type, 'sent=', out.length, 'wp', wpRes.status, wpBody);
}

app.post('/send_mail', (req, res) => {
  const body = req.body || {};
  const ordersIn = Array.isArray(body.orders) ? body.orders : [];
  const type = String(body.type || '');

  res.status(200).json({
    success: true,
    message: 'accepted',
    count: ordersIn.length,
    type,
  });

  runInBackground(sendMailJob(ordersIn, type));
});

// memory mein last historyId (Firebase nahi)
let lastHistoryId = '';

// Pub/Sub → Gmail → restinfoot POST → phir response
app.post('/gmailwebhook', async (req, res) => {
  try {
    // 1) historyId from Pub/Sub
    let historyId = '';
    let emailAddress = MY_EMAIL;
    if (req.body && req.body.message && req.body.message.data) {
      let raw = String(req.body.message.data).replace(/-/g, '+').replace(/_/g, '/');
      while (raw.length % 4) raw += '=';
      const decoded = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
      historyId = String(decoded.historyId || '');
      emailAddress = decoded.emailAddress || MY_EMAIL;
    } else if (req.body && req.body.historyId) {
      historyId = String(req.body.historyId);
    }
    if (!historyId) {
      return res.status(200).json({ success: false, message: 'no historyId' });
    }

    // 2) Gmail client (OAuth)
    const gmail = getGmailClient();

    // 3) first time seed
    if (!lastHistoryId) {
      const profile = await gmail.users.getProfile({ userId: 'me' });
      lastHistoryId = String((profile.data && profile.data.historyId) || historyId);
      return res.status(200).json({ success: true, message: 'seeded', historyId: lastHistoryId });
    }

    const startId = lastHistoryId;

    // 4) history → message ids
    const msgIds = new Set();
    let pageToken = '';
    let newestHistoryId = startId;
    try {
      do {
        const histRes = await gmail.users.history.list({
          userId: 'me',
          startHistoryId: startId,
          historyTypes: ['messageAdded'],
          maxResults: 100,
          pageToken: pageToken || undefined,
        });
        const hist = histRes.data || {};
        if (hist.historyId) newestHistoryId = String(hist.historyId);
        for (const h of hist.history || []) {
          if (h.id) newestHistoryId = String(h.id);
          for (const a of h.messagesAdded || []) {
            if (a.message && a.message.id) msgIds.add(String(a.message.id));
          }
        }
        pageToken = hist.nextPageToken || '';
      } while (pageToken);
    } catch (e) {
      if (e.code === 404) {
        const profile = await gmail.users.getProfile({ userId: 'me' });
        lastHistoryId = String((profile.data && profile.data.historyId) || historyId);
        return res.status(200).json({ success: true, message: 'history reset', historyId: lastHistoryId });
      }
      throw e;
    }

    lastHistoryId = newestHistoryId;
    if (!msgIds.size) {
      return res.status(200).json({ success: true, message: 'no new messages', historyId: newestHistoryId });
    }

    // 5) full messages → inbound only
    const messages = [];
    for (const id of msgIds) {
      const full = await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
      const msg = full.data;
      if (!msg || !msg.id) continue;

      const headers = (msg.payload && msg.payload.headers) || [];
      const hdr = (name) => gmailHdr(headers, name);
      const { html, plain, atts } = extractGmailParts(msg.payload);

      let body = html || '';
      if (!body && plain) {
        body = plain.includes('<')
          ? plain
          : plain.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
      }

      const from = hdr('From');
      const to = hdr('To');
      const subject = hdr('Subject') || '(no subject)';
      const labels = Array.isArray(msg.labelIds) ? msg.labelIds : [];
      const fromLow = from.toLowerCase();
      const skipCheck = (from + ' ' + subject + ' ' + to).toLowerCase();

      // Outbound / own mailbox — restinfoot API pe mat bhejo
      const isOut =
        labels.includes('SENT') ||
        fromLow.includes(MY_EMAIL.toLowerCase());
      if (isOut) continue;

      // Razorpay mails — restinfoot API pe mat bhejo
      if (skipCheck.includes('razorpay')) continue;

      const d = new Date(msg.internalDate ? Number(msg.internalDate) : Date.now());
      const pad = (n) => String(n).padStart(2, '0');
      const created =
        d.getFullYear() +
        '-' +
        pad(d.getMonth() + 1) +
        '-' +
        pad(d.getDate()) +
        ' ' +
        pad(d.getHours()) +
        ':' +
        pad(d.getMinutes()) +
        ':' +
        pad(d.getSeconds());

      messages.push({
        thread_id: String(msg.threadId || ''),
        msg_id: String(msg.id || ''),
        rfc_message_id: hdr('Message-ID'),
        mail_from: from,
        mail_to: to,
        mail_cc: hdr('Cc'),
        mail_bcc: hdr('Bcc'),
        subject,
        body,
        direction: 'in',
        mail_type: 'reply',
        is_read: 0,
        attachments_json: JSON.stringify(atts),
        created_at: created,
        updated_at: created,
      });
    }

    if (!messages.length) {
      return res.status(200).json({ success: true, message: 'no inbound', historyId: newestHistoryId });
    }

    // 6) restinfoot webhook — fail ho to bhi Pub/Sub ko 200
    let wpStatus = 0;
    let wpData = null;
    try {
      const wpRes = await fetch(WP_HOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': WP_BROWSER_UA },
        body: JSON.stringify({
          source: 'node-gmail',
          emailAddress,
          historyId: newestHistoryId,
          messages,
        }),
      });
      wpStatus = wpRes.status;
      const wpText = await wpRes.text();
      console.log(`[gmailwebhook] WordPress response status: ${wpStatus}`);
      try {
        wpData = wpText ? JSON.parse(wpText) : null;
      } catch (_) {
        wpData = { raw: wpText };
      }
    } catch (wpErr) {
      console.error('[gmailwebhook] wp hook error', wpErr.message);
      wpData = { success: false, message: wpErr.message };
    }

    return res.status(200).json({
      success: true,
      count: messages.length,
      historyId: newestHistoryId,
      wp_status: wpStatus,
      wp: wpData,
    });
  } catch (err) {
    console.error('[gmailwebhook] error', err.message);
    return res.status(200).json({ success: false, message: err.message });
  }
});

// Call Log & Meta Leads Firestore (mudrafinance-a404e Service Account)
const mudraServiceAccount = {
  type: 'service_account',
  project_id: 'mudrafinance-a404e',
  private_key_id: '32acb338ddfa16da8d433c70a5430480275a525f',
  private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC4ave8YL9/6qpR\nFqo8LF/IEAOL7+nmyPDMPlMGmccWWAJmWPqSkqWHdsOqdVBc3+OM3eQosTUS9s/H\nBv7wcX2Wv0vhjKv9qF+IcD6QWiN3CPwmrSJwsOIm9YEs63KCISk9mTBFsT71Kmd0\ncsVDuTw25w6qSXg0Rq8l+eJ70/zpD4AAvTQN6Sh7ZC23TfBLItUQnp2HNKbMBZU4\nPb1V04Ayu8pvA6epvzxV45ENVUnEReTRN4VDxWEtfzlhM7w3N2umOIIl4L4xhUUp\nxBTNCLo5shL6IbEyNC1kjCicy+usAiKHRaWKRfOF1N9uLR6qUj+wPrkLV2DsCCNT\newUVMKj1AgMBAAECggEADL7r31uqcJtV6SPRYTZJ6mhc7mOG/Xne1qbqExc2wM8V\nX2B/9Phos1uce1//TWP19KrzVXKl8ekYBC/yF8koPm57Ppv72Ry1eZcUY+Ku98+p\nqbymmDZJcxrdsi6Vq/PBx22aff6ZlNU48D3sb1lSlZLTmyZXxfkqqsvCAP/uR2c6\nH93Yr+3ML1A/yogwJKJhiJuiKh1HP4zxb/nfjbg/SPUYqyhsKJnxYygj+nQFsLCP\nBJKOizYvZJ2CBzzuUelJ6xxGul2cEMy336y6KmLte71TNMur1fpoLq8ji4BW7SxC\n9EKTdC3PQzNAvBFXtIUjFOR1SWBYfRl/Ctv3Vpu1QwKBgQDyxSdjdWF3uYaU2JUn\nEIeN/7976Aq6x1nrrWXuMiJiTXf/XzgudAYIAzAHwKu2jRz0LOHSp26ZpZs8VVHT\nah6dF1jKtiUE/jYkl7XJ2WcAE7z80xySbnM+UVhGwpEsWgjcjMOgc0cYDnE0qKix\nxcBtPDdakrIW+Ndeq8j4NnPALwKBgQDCd8AsHJ1GKEfYhaZoXdDuq/oTQIbnBqqI\nV6Xm1/fvHXNnH3H8q5Y4W8VcOIN5O7lN8kT2MQahZGcTIZZ7eats1/DvfqKTnu6r\nN1aPgIbcKbLLJU2Y+irIoypC27vW4z5cIe2BeO1Px9elf0nxEZ+p0JqIY5XIPk3l\nN8Knz53cGwKBgQCKaITQW3e6PnfQHLrMjsv51TlidyTG4CkQCMf4SXT4/pnPaoYp\nVdSqdMbJZLuBVGqRe5Uz+GlCB/y9JReFpRbXERx6VeY9NoG/0w69ickDbj1tFx9P\nDNF/Ufk2Pm9uDdbHhylxLMf3myRHlXC4CbpvjMkyRjhqiGyheOcXPFQ52QKBgCjV\nPjvE8l0l3hgf0BZABLvozoS2Wt0tsCcayFIVbRD/TRkNKEEWwl8pHeLEVw7gtIMi\naMqM9shyrZX9ynw4yv76xLN1EqwOhizbXMibAzY9ZzZyqb2CYfNpF1mci++OHaz4\nzscN3j6PRr+QX7VHrw/YJmqXBn9aXb7Qm4Xi+VGbAoGAAN++TIrR6yANBwGEAvGy\n0648O7A9Eyneur/UZGmtwUhO/751GtTSd+yijfvW1j3NI3Ies1ym8PKvmpJpkyB1\nvNjNVZh8mERrdYBMisFH/BHRGRn7SnMVX5nHVT7AlLzfh9QZ4SpschqPjJYs0FUI\nty3jsM7gFGPyJLK64CRHOHQ=\n-----END PRIVATE KEY-----\n',
  client_email: 'firebase-adminsdk-fbsvc@mudrafinance-a404e.iam.gserviceaccount.com',
};

const mudraFirestore = new Firestore({
  projectId: mudraServiceAccount.project_id,
  credentials: {
    type: mudraServiceAccount.type,
    project_id: mudraServiceAccount.project_id,
    client_email: mudraServiceAccount.client_email,
    private_key: mudraServiceAccount.private_key,
  },
});

const CALL_LOGS_COLLECTION = 'call_logs_queue';
const WP_CALL_LOG_HOOK = 'https://api.restinfoot.com/webhook/call-log-hook.php';

function normalizePhone(val) {
  const digits = String(val || '').replace(/\D+/g, '');
  if (!digits) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

async function saveCallLogsToFirestore(list, spUser) {
  try {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;

      const user = normalizePhone(item.user || item.salesperson_number) || spUser;
      const number = normalizePhone(item.number || item.customer_number);
      const timestamp = Number(item.timestamp || item.call_timestamp || 0);
      const status = String(item.status || item.type || 'unknown').toLowerCase().trim();
      const duration = Number(item.duration || 0);

      // Skip storing outgoing calls with 0 duration
      if (status === 'outgoing' && duration <= 0) {
        continue;
      }

      if (user && number && timestamp) {
        const docId = `${user}_${number}_${timestamp}`;
        await mudraFirestore.collection(CALL_LOGS_COLLECTION).doc(docId).set({
          user,
          number,
          status,
          duration,
          timestamp,
        });
      }
    }
  } catch (err) {
    console.error('[calllogwebhook] Error saving to Firestore:', err.message);
  }
}

// 1) POST /calllogwebhook: Immediate response -> runInBackground main Firestore save
app.post(['/calllogwebhook'], (req, res) => {
  const data = req.body || {};
  const spUser = normalizePhone(data.user || data.salesperson_number);
  const list = Array.isArray(data.calls)
    ? data.calls
    : Array.isArray(data.logs)
      ? data.logs
      : Array.isArray(data)
        ? data
        : [data];

  res.status(200).json({
    success: true,
    message: 'accepted',
    count: list.length,
  });

  runInBackground(saveCallLogsToFirestore(list, spUser));
});

async function flushCallLogsBackground(docs, logs) {
  if (!docs || !docs.length || !logs || !logs.length) return;
  try {
    // Filter out outgoing calls with duration 0 before sending to WordPress
    const validLogs = logs.filter((log) => {
      const status = String(log.status || log.type || '').toLowerCase().trim();
      const duration = Number(log.duration || 0);
      return !(status === 'outgoing' && duration <= 0);
    });

    if (validLogs.length > 0) {
      console.log(`[flushwebhook] Posting ${validLogs.length} call logs (${logs.length - validLogs.length} outgoing 0-dur skipped) to WordPress in background...`);
      const wpRes = await fetch(WP_CALL_LOG_HOOK, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        body: JSON.stringify({ source: 'node-call-log', logs: validLogs }),
      });

      const wpText = await wpRes.text();
      console.log('[flushwebhook] WordPress status:', wpRes.status, wpText.substring(0, 100));

      if (wpRes.ok) {
        for (const doc of docs) {
          await doc.ref.delete();
        }
        console.log(`[flushwebhook] Deleted ${docs.length} call log docs from Firestore (mudrafinance-a404e)`);
      } else {
        console.error('[flushwebhook] WP post failed:', wpRes.status, wpText);
      }
    } else {
      // All docs in this batch are outgoing with 0 duration: skip WP post, directly delete from Firestore
      console.log(`[flushwebhook] All ${docs.length} call logs are outgoing 0-dur. Deleting directly from Firestore...`);
      for (const doc of docs) {
        await doc.ref.delete();
      }
      console.log(`[flushwebhook] Deleted ${docs.length} call log docs from Firestore (mudrafinance-a404e)`);
    }
  } catch (err) {
    console.error('[flushwebhook] Error in background:', err.message);
  }
}

// 2) GET & POST /flushwebhook & /flushcall: Firestore ki entries get (with optional user phone & count) -> Immediate response -> Restinfoot POST & Delete in background
app.all(
  [
    '/flushwebhook',
    '/flushcall',
    '/flushwebhook/:count',
    '/flushcall/:count',
    '/flushwebhook/:user/:count',
    '/flushcall/:user/:count',
  ],
  async (req, res) => {
    try {
      const rawCount = req.query.count ?? req.query.limit ?? req.body?.count ?? req.body?.limit ?? req.params.count;
      let parsedCount = parseInt(rawCount, 10);

      const rawUser =
        req.query.user ??
        req.query.phone ??
        req.query.user_phone ??
        req.query.salesperson_number ??
        req.query.salesperson_phone ??
        req.body?.user ??
        req.body?.phone ??
        req.body?.user_phone ??
        req.params.user;

      let user = normalizePhone(rawUser);

      // If count param contains a 10-digit phone (e.g. /flushcall/9876543210)
      if (!user && req.params.count && String(req.params.count).length >= 10) {
        user = normalizePhone(req.params.count);
        parsedCount = NaN;
      }

      const limitCount = Number.isInteger(parsedCount) && parsedCount > 0 ? parsedCount : 10;

      let query = mudraFirestore.collection(CALL_LOGS_COLLECTION);
      if (user) {
        query = query.where('user', '==', user);
      }
      query = query.limit(limitCount);

      const snapshot = await query.get();
      if (snapshot.empty) {
        return res.status(200).json({
          success: true,
          message: 'empty',
          count: 0,
          user: user || null,
          limit: limitCount,
        });
      }

      const docs = snapshot.docs;
      const logs = docs.map((doc) => doc.data());

      // Immediate response
      res.status(200).json({
        success: true,
        message: 'flushing in background',
        count: docs.length,
        user: user || null,
        limit: limitCount,
      });

      // Run sync & delete in background
      runInBackground(flushCallLogsBackground(docs, logs));
    } catch (err) {
      console.error('[flushwebhook] Error:', err.message);
      return res.status(200).json({ success: false, error: err.message });
    }
  }
);

// Meta Leads Webhook & Flush Leads (mudrafinance-a404e Firestore)
const META_LEADS_COLLECTION = 'meta_leads_queue';
const WP_META_LEAD_HOOK = 'https://api.restinfoot.com/webhook/meta-lead-hook.php';

function extractLeadItem(raw) {
  if (!raw || typeof raw !== 'object') return null;

  let item = raw;
  if (raw.entry && Array.isArray(raw.entry) && raw.entry[0]?.changes && Array.isArray(raw.entry[0].changes)) {
    item = raw.entry[0].changes[0]?.value || raw;
  }

  // Handle Facebook Lead Ads field_data array if present
  if (Array.isArray(item.field_data)) {
    const fd = {};
    for (const f of item.field_data) {
      if (f && f.name) {
        const val = Array.isArray(f.values) ? f.values[0] : f.value || '';
        fd[String(f.name).toLowerCase()] = val;
      }
    }
    item = { ...item, ...fd };
  }

  const metaId = String(item.meta_id || item.id || item.leadgen_id || item.lead_id || '').trim();
  const name = String(item.name || item.full_name || item.customer_name || '').trim();
  const phoneNo = normalizePhone(item.phone_no || item.phone || item.mobile || item.phone_number || item.contact_no);
  const whatsNo = normalizePhone(item.whats_no || item.whatsapp || item.whatsapp_no || item.whatsapp_number) || phoneNo;
  const store = String(item.store || '').toLowerCase().trim() === 'yes' ? 'yes' : 'no';
  const storeName = String(item.store_name || item.shop_name || item.business_name || '').trim();
  const state = String(item.state || '').trim();
  const city = String(item.city || '').trim();
  const timestamp = item.timestamp || item.created_time || item.created_at || new Date().toISOString();

  if (metaId || phoneNo) {
    return {
      meta_id: metaId || (phoneNo ? `${phoneNo}_${Date.now()}` : `${Date.now()}`),
      name,
      phone_no: phoneNo,
      whats_no: whatsNo,
      store,
      store_name: storeName,
      state,
      city,
      timestamp,
      raw_payload: typeof item === 'object' ? item : {},
    };
  }
  return null;
}

// 1) POST /metaleadwebhook: Lead aayi -> Firestore collection (meta_leads_queue) main save
app.post(['/metaleadwebhook'], async (req, res) => {
  try {
    const data = req.body || {};
    let items = [];

    if (Array.isArray(data)) {
      items = data;
    } else if (Array.isArray(data.leads)) {
      items = data.leads;
    } else if (Array.isArray(data.entry)) {
      items = [data];
    } else {
      items = [data];
    }

    const savedDocs = [];
    for (const raw of items) {
      const lead = extractLeadItem(raw);
      if (lead && lead.meta_id) {
        const docId = String(lead.meta_id);
        await mudraFirestore.collection(META_LEADS_COLLECTION).doc(docId).set(lead);
        savedDocs.push(docId);
      }
    }

    if (savedDocs.length > 0) {
      return res.status(200).json({
        success: true,
        message: 'saved',
        count: savedDocs.length,
        docIds: savedDocs,
      });
    }

    return res.status(200).json({ success: false, message: 'invalid or empty lead data' });
  } catch (err) {
    console.error('[metaleadwebhook] Error:', err.message);
    return res.status(200).json({ success: false, error: err.message });
  }
});

async function flushMetaLeadsBackground(docs, leads) {
  if (!docs || !docs.length || !leads || !leads.length) return;
  try {
    console.log(`[flushlead] Posting ${leads.length} meta leads to WordPress in background...`);
    const wpRes = await fetch(WP_META_LEAD_HOOK, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({ source: 'node-meta-lead', leads }),
    });

    const wpText = await wpRes.text();
    console.log('[flushlead] WordPress status:', wpRes.status, wpText.substring(0, 100));

    if (wpRes.ok) {
      for (const doc of docs) {
        await doc.ref.delete();
      }
      console.log(`[flushlead] Deleted ${docs.length} meta lead docs from Firestore (mudrafinance-a404e)`);
    } else {
      console.error('[flushlead] WP post failed:', wpRes.status, wpText);
    }
  } catch (err) {
    console.error('[flushlead] Error in background:', err.message);
  }
}

// 2) GET /flushlead & /flushleads: Firestore ki leads get -> Immediate response -> WordPress meta-lead-hook POST & Delete in background
app.get(['/flushlead', '/flushleads', '/flushlead/:count', '/flushleads/:count'], async (req, res) => {
  try {
    const rawCount = req.query.count ?? req.params.count;
    const parsedCount = parseInt(rawCount, 10);
    const limitCount = Number.isInteger(parsedCount) && parsedCount > 0 ? parsedCount : 10;

    const snapshot = await mudraFirestore.collection(META_LEADS_COLLECTION).limit(limitCount).get();
    if (snapshot.empty) {
      return res.status(200).json({ success: true, message: 'empty', count: 0, limit: limitCount });
    }

    const docs = snapshot.docs;
    const leads = docs.map((doc) => doc.data());

    // Immediate response
    res.status(200).json({
      success: true,
      message: 'flushing in background',
      count: docs.length,
      limit: limitCount,
    });

    // Run sync & delete in background
    runInBackground(flushMetaLeadsBackground(docs, leads));
  } catch (err) {
    console.error('[flushlead] Error:', err.message);
    return res.status(200).json({ success: false, error: err.message });
  }
});

// ==========================================
// Job Leads Webhook & Flush Leads (mudrafinance-a404e Firestore)
// ==========================================
const JOB_LEADS_COLLECTION = 'job_leads_queue';
const WP_JOB_LEAD_HOOK = 'https://api.restinfoot.com/webhook/job-lead-hook.php';

function extractJobLeadItem(raw) {
  if (!raw || typeof raw !== 'object') return null;

  let item = raw;
  if (raw.entry && Array.isArray(raw.entry) && raw.entry[0]?.changes && Array.isArray(raw.entry[0].changes)) {
    item = raw.entry[0].changes[0]?.value || raw;
  }

  // Handle Facebook Lead Ads field_data array if present
  if (Array.isArray(item.field_data)) {
    const fd = {};
    for (const f of item.field_data) {
      if (f && f.name) {
        const val = Array.isArray(f.values) ? f.values[0] : f.value || '';
        fd[String(f.name).toLowerCase()] = val;
      }
    }
    item = { ...item, ...fd };
  }

  const cleanYn = (v) => (String(v || '').toLowerCase().trim() === 'yes' ? 'yes' : 'no');

  const metaId = String(item.meta_id || item.id || item.leadgen_id || item.lead_id || '').trim();
  const name = String(item.name || item.full_name || item.customer_name || '').trim();
  const phoneNo = normalizePhone(item.phone_no || item.phone || item.mobile || item.phone_number || item.contact_no);
  const whatsNo = normalizePhone(item.whats_no || item.whatsapp || item.whatsapp_no || item.whatsapp_number) || phoneNo;
  const agra = cleanYn(item.agra);
  const footwear = cleanYn(item.footwear_knowlegde || item.footwear_knowledge || item.footwear);
  const sale = cleanYn(item.sale_expirance || item.sales_experience || item.sales);
  const comm = cleanYn(item.skill_comunication || item.skill_communication || item.communication);
  const comp = cleanYn(item.skill_computer || item.computer_skill || item.computer);
  const timestamp = item.timestamp || item.created_time || item.created_at || new Date().toISOString();

  if (metaId || phoneNo) {
    return {
      meta_id: metaId || (phoneNo ? `${phoneNo}_${Date.now()}` : `${Date.now()}`),
      name,
      phone_no: phoneNo,
      whats_no: whatsNo,
      agra,
      footwear_knowlegde: footwear,
      sale_expirance: sale,
      skill_comunication: comm,
      skill_computer: comp,
      timestamp,
      raw_payload: typeof item === 'object' ? item : {},
    };
  }
  return null;
}

// 1) POST /jobleadhook: Job lead aayi -> Firestore collection (job_leads_queue) main save
app.post(['/jobleadhook', '/jobleadwebhook'], async (req, res) => {
  try {
    const data = req.body || {};
    let items = [];

    if (Array.isArray(data)) {
      items = data;
    } else if (Array.isArray(data.leads)) {
      items = data.leads;
    } else if (Array.isArray(data.entry)) {
      items = [data];
    } else {
      items = [data];
    }

    const savedDocs = [];
    for (const raw of items) {
      const lead = extractJobLeadItem(raw);
      if (lead && lead.meta_id) {
        const docId = String(lead.meta_id);
        await mudraFirestore.collection(JOB_LEADS_COLLECTION).doc(docId).set(lead);
        savedDocs.push(docId);
      }
    }

    if (savedDocs.length > 0) {
      return res.status(200).json({
        success: true,
        message: 'saved',
        count: savedDocs.length,
        docIds: savedDocs,
      });
    }

    return res.status(200).json({ success: false, message: 'invalid or empty lead data' });
  } catch (err) {
    console.error('[jobleadhook] Error:', err.message);
    return res.status(200).json({ success: false, error: err.message });
  }
});

async function flushJobLeadsBackground(docs, leads) {
  if (!docs || !docs.length || !leads || !leads.length) return;
  try {
    console.log(`[flushjoblead] Posting ${leads.length} job leads to WordPress in background...`);
    const wpRes = await fetch(WP_JOB_LEAD_HOOK, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({ source: 'node-job-lead', leads }),
    });

    const wpText = await wpRes.text();
    console.log('[flushjoblead] WordPress status:', wpRes.status, wpText.substring(0, 100));

    if (wpRes.ok) {
      for (const doc of docs) {
        await doc.ref.delete();
      }
      console.log(`[flushjoblead] Deleted ${docs.length} job lead docs from Firestore (mudrafinance-a404e)`);
    } else {
      console.error('[flushjoblead] WP post failed:', wpRes.status, wpText);
    }
  } catch (err) {
    console.error('[flushjoblead] Error in background:', err.message);
  }
}

// 2) GET /flushjoblead & /flushjobleads: Firestore ki job leads get -> Immediate response -> WordPress job-lead-hook POST & Delete in background
app.get(['/flushjoblead', '/flushjobleads', '/flushjoblead/:count', '/flushjobleads/:count'], async (req, res) => {
  try {
    const rawCount = req.query.count ?? req.params.count;
    const parsedCount = parseInt(rawCount, 10);
    const limitCount = Number.isInteger(parsedCount) && parsedCount > 0 ? parsedCount : 10;

    const snapshot = await mudraFirestore.collection(JOB_LEADS_COLLECTION).limit(limitCount).get();
    if (snapshot.empty) {
      return res.status(200).json({ success: true, message: 'empty', count: 0, limit: limitCount });
    }

    const docs = snapshot.docs;
    const leads = docs.map((doc) => doc.data());

    // Immediate response
    res.status(200).json({
      success: true,
      message: 'flushing in background',
      count: docs.length,
      limit: limitCount,
    });

    // Run sync & delete in background
    runInBackground(flushJobLeadsBackground(docs, leads));
  } catch (err) {
    console.error('[flushjoblead] Error:', err.message);
    return res.status(200).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------
// sendFcmNotification (fcm_notification): Send FCM HTTP v1 Notification
// - If topic === 'all': sends 1 FCM request directly.
// - If topic is array of numbers or comma-separated string: sends batch with topic: user_phone.
// -------------------------------------------------------------
async function sendFcmNotification(payload = {}) {
  const projectId = process.env.FIRESTORE_PROJECT_ID;
  if (!projectId || !process.env.FIRESTORE_CLIENT_EMAIL || !process.env.FIRESTORE_PRIVATE_KEY) {
    throw new Error('Firebase credentials (FIRESTORE_PROJECT_ID, FIRESTORE_CLIENT_EMAIL, FIRESTORE_PRIVATE_KEY) are not set in environment.');
  }

  // 1) Get Google OAuth2 Access Token
  const client = await fcmAuth.getClient();
  const tokenRes = await client.getAccessToken();
  const accessToken = typeof tokenRes === 'string' ? tokenRes : (tokenRes && tokenRes.token ? tokenRes.token : null);

  if (!accessToken) {
    throw new Error('Could not obtain FCM OAuth2 access token.');
  }

  // 2) Extract base message object (as sent by caller)
  let baseMessage = payload.message ? { ...payload.message } : { ...payload };
  delete baseMessage.items;
  delete baseMessage.sms_body;
  delete baseMessage.phones;
  delete baseMessage.users;
  delete baseMessage.carts;

  // 3) Inspect topic from all possible fields
  let topicList = [];
  if (Array.isArray(payload.topic)) {
    topicList.push(...payload.topic);
  }
  if (Array.isArray(baseMessage.topic)) {
    topicList.push(...baseMessage.topic);
  }
  if (Array.isArray(payload.topics)) {
    topicList.push(...payload.topics);
  }
  if (Array.isArray(payload.phones)) {
    topicList.push(...payload.phones);
  }
  if (Array.isArray(payload.users)) {
    topicList.push(...payload.users);
  }

  const rawTopic = payload.topic || baseMessage.topic;
  const hasExplicitList =
    Array.isArray(payload.topic) ||
    Array.isArray(baseMessage.topic) ||
    Array.isArray(payload.topics) ||
    Array.isArray(payload.phones) ||
    Array.isArray(payload.users) ||
    (Array.isArray(payload.items) && rawTopic !== 'all') ||
    (typeof rawTopic === 'string' && rawTopic.includes(','));

  if (topicList.length === 0 && typeof rawTopic === 'string' && rawTopic.includes(',')) {
    topicList.push(...rawTopic.split(','));
  }

  // If no topic array found but items exists and rawTopic is not explicitly 'all', extract from items
  if (topicList.length === 0 && Array.isArray(payload.items) && rawTopic !== 'all') {
    topicList.push(...payload.items.map((it) => it.customer_no || it.customer_phone || it.mobile || it.phone || ''));
  }

  // Deduplicate target topics and format as user_<10digits> if it's a phone number
  const targetTopics = new Set();
  for (const item of topicList) {
    const str = String(item || '').trim();
    if (!str || str.toLowerCase() === 'all') continue;

    const digits = str.replace(/\D+/g, '').slice(-10);
    if (digits.length === 10) {
      targetTopics.add(`user_${digits}`);
    } else {
      targetTopics.add(str);
    }
  }

  // Guard: never fall back to 'all' broadcast if caller explicitly passed a target list/array that had 0 valid targets
  if (targetTopics.size === 0 && hasExplicitList) {
    console.warn('[FCM v1] Skipped: explicit topic/phone list had 0 valid targets (prevented accidental all-user broadcast).');
    return {
      success: false,
      sent_count: 0,
      failed_count: 0,
      total: 0,
      error: 'No valid target topics or phone numbers provided.',
    };
  }

  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

  // Case A: multiple topics provided (array or comma-separated list) -> send bounded batches
  if (targetTopics.size > 0) {
    const topics = Array.from(targetTopics);
    console.log(`[FCM v1] Sending batch to ${topics.length} topics (sample: ${topics.slice(0, 5).join(', ')})`);

    let successCount = 0;
    let failedCount = 0;
    const sampleResults = [];
    const BATCH_SIZE = 20;

    for (let i = 0; i < topics.length; i += BATCH_SIZE) {
      const chunk = topics.slice(i, i + BATCH_SIZE);
      const promises = chunk.map(async (t) => {
        const message = { ...baseMessage, topic: t };
        try {
          const res = await fetch(fcmUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${accessToken}`,
            },
            body: JSON.stringify({ message }),
          });
          const data = await res.json();
          if (!res.ok) {
            console.error(`[FCM v1] Error sending to topic ${t}:`, res.status, data);
          }
          return { topic: t, ok: res.ok, status: res.status, data };
        } catch (err) {
          console.error(`[FCM v1] Network error for topic ${t}:`, err.message);
          return { topic: t, ok: false, error: err.message };
        }
      });

      const chunkResults = await Promise.all(promises);
      for (const r of chunkResults) {
        if (r.ok) successCount++;
        else failedCount++;
        if (sampleResults.length < 50) {
          sampleResults.push(r);
        }
      }
      if (i + BATCH_SIZE < topics.length) {
        await new Promise((r) => setTimeout(r, 25));
      }
    }

    console.log(`[FCM v1] Sent ${successCount}/${topics.length} notifications (failed: ${failedCount})`);
    return {
      success: successCount > 0,
      sent_count: successCount,
      failed_count: failedCount,
      total: topics.length,
      results: sampleResults,
    };
  }

  // Case B: single string topic (e.g. 'all' or 'user_9027408729')
  let singleTopic = (typeof rawTopic === 'string' && rawTopic.trim()) ? rawTopic.trim() : 'all';
  if (singleTopic !== 'all' && !singleTopic.startsWith('user_') && /^\d{10}$/.test(singleTopic)) {
    singleTopic = `user_${singleTopic}`;
  }

  const message = { ...baseMessage, topic: singleTopic };
  console.log(`[FCM v1] Sending single notification to topic: ${singleTopic}`);

  const fcmRes = await fetch(fcmUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ message }),
  });

  const fcmData = await fcmRes.json();
  console.log('[FCM v1] Single response:', fcmRes.status, fcmData);

  return {
    success: fcmRes.ok,
    status: fcmRes.status,
    topic: singleTopic,
    message_id: fcmData.name,
    response: fcmData,
    sent_payload: { message },
  };
}

const fcm_notification = sendFcmNotification;

// Shared SMS queue: sends to Firestore per salesperson with 1 sec delay between repeats
async function sendSmsQueue(items, defaultSmsBody = '') {
  if (!Array.isArray(items) || items.length === 0) return;

  const spMap = {};
  const seenPairs = new Set();

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    let sp = String(item.salesperson_no || item.phone_no || '').replace(/\D+/g, '');
    if (sp.length === 12 && sp.startsWith('91')) sp = sp.slice(2);

    let cust = String(item.customer_no || item.sms_to || item.mobile || '').replace(/\D+/g, '');
    if (cust.length === 12 && cust.startsWith('91')) cust = cust.slice(2);

    const msgBody = String(item.sms_body || defaultSmsBody || '').trim();
    if (sp.length === 10 && cust.length === 10 && msgBody) {
      const key = `${sp}_${cust}_${msgBody}`;
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        if (!spMap[sp]) spMap[sp] = [];
        spMap[sp].push({ cust, msgBody });
      }
    }
  }

  const spList = Object.keys(spMap);
  const maxRounds = spList.reduce((m, sp) => Math.max(m, spMap[sp].length), 0);

  for (let round = 0; round < maxRounds; round++) {
    const tasks = [];
    for (const sp of spList) {
      if (round < spMap[sp].length) {
        const { cust, msgBody } = spMap[sp][round];
        tasks.push(
          firestore.collection('users').doc(sp).collection('sendmsg').doc('send')
            .set({ SmsBody: msgBody, SmsTo: cust, send: 'yes' })
            .catch((err) => console.error(`[sms] Failed SP ${sp} -> ${cust}:`, err.message))
        );
      }
    }
    await Promise.all(tasks);
    if (round < maxRounds - 1) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// POST /app-cart & /app-cart-notification: FCM push + SMS
async function processAppCartNotificationsBackground(items, options = {}) {
  try {
    if (!Array.isArray(items) || items.length === 0) return;
    const smsBody = options.sms_body || 'You have items in your Restinfoot cart. Complete your order whenever you\'re ready.\n\nComplete order now\nhttps://restinfoot.com/shop?checkout=true';
    try {
      await sendFcmNotification(options);
    } catch (fcmErr) {
      console.error('[app-cart] FCM notification error:', fcmErr.message);
    }
    await sendSmsQueue(items, smsBody);
  } catch (err) {
    console.error('[app-cart] Fatal error:', err);
  }
}

app.post(['/app-cart', '/app-cart-notification'], (req, res) => {
  const body = req.body || {};
  const items = Array.isArray(body) ? body : (Array.isArray(body.items) ? body.items : (Array.isArray(body.carts) ? body.carts : []));
  res.status(200).json({ success: true, message: 'Processing in background', count: items.length });
  if (items.length > 0) runInBackground(processAppCartNotificationsBackground(items, body));
});

// POST /send_sms: Simple bulk SMS hook (array of { phone_no, sms_to, sms_body? } or { phone_no, sms_to: [...], sms_body })
app.post(['/send_sms', '/send-sms'], (req, res) => {
  const body = req.body || {};
  let items = Array.isArray(body) ? body : (Array.isArray(body.items) ? body.items : []);
  if (!items.length && Array.isArray(body.sms_to)) {
    items = body.sms_to.map((to) => ({ phone_no: body.phone_no, sms_to: to }));
  }
  res.status(200).json({ success: true, message: 'Processing SMS in background', count: items.length });
  if (items.length > 0) runInBackground(sendSmsQueue(items, body.sms_body || ''));
});

// -------------------------------------------------------------
// POST /push_notification & /fcm_notification: Send FCM HTTP v1 Notification
// Documentation: https://firebase.google.com/docs/cloud-messaging/send/v1-api
// -------------------------------------------------------------
const PUSH_NOTIFICATION_ROUTES = [
  '/push_notification',
  '/fcm_notification',
];

function handlePushNotification(req, res) {
  if (!req.body || typeof req.body !== 'object' || Object.keys(req.body).length === 0) {
    return res.status(400).json({
      success: false,
      message: 'Request body cannot be empty.',
    });
  }

  res.status(200).json({
    success: true,
    message: 'accepted',
  });

  runInBackground(sendFcmNotification(req.body));
}

app.post(PUSH_NOTIFICATION_ROUTES, handlePushNotification);
app.get(PUSH_NOTIFICATION_ROUTES, (req, res) => {
  return res.status(200).json({
    success: true,
    message: 'FCM HTTP v1 Push Notification endpoint is ready. Send POST with FCM payload.',
    project_id: process.env.FIRESTORE_PROJECT_ID || 'not_configured',
  });
});

// -------------------------------------------------------------
// WhatsApp Cloud API Webhook Receiver + Background Forwarder
// Meta Callback URL: /whatsappwebhook (GET verify, POST events)
// Forwards parsed messages (with media flags/metadata) & read/delivery statuses to WP hook
// -------------------------------------------------------------
const WHATSAPP_WEBHOOK_ROUTES = ['/whatsappwebhook', '/whatsapp-webhook', '/whatsapp'];
const WHATSAPP_STATUS_COLLECTION = 'whatsapp_statuses_queue';
const WA_STATUS_RANK = { sent: 1, delivered: 2, read: 3, failed: 4 };

function safeWaDocId(wamid) {
  return String(wamid || '').trim().replace(/[\/#?%]+/g, '_');
}

function normalizeWaPhone(val) {
  let d = String(val || '').replace(/\D+/g, '');
  if (d.length === 10) d = '91' + d;
  else if (d.length === 11 && d.startsWith('0')) d = '91' + d.slice(1);
  return d;
}

function formatWaIstTimestamp(unixSec) {
  const ms = Number(unixSec) > 0 ? Number(unixSec) * 1000 : Date.now();
  return new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' });
}

function parseWaIncomingMessage(m, contactsMap) {
  const phone = normalizeWaPhone(m.from || '');
  const wamid = String(m.id || '').trim();
  if (!phone) return null;

  const mtype = String(m.type || 'text').trim().toLowerCase() || 'text';
  const tsRaw = Number(m.timestamp || 0);
  const msgDt = formatWaIstTimestamp(tsRaw);
  let replyToWamid = String((m.context && m.context.id) || '').trim();

  let msgText = '';
  let hasMedia = false;
  let mediaId = '';
  let attachmentName = '';
  let mimeType = '';
  let mediaSha256 = '';

  if (mtype === 'text') {
    msgText = String((m.text && m.text.body) || '');
  } else if (['image', 'document', 'audio', 'video', 'sticker'].includes(mtype)) {
    const obj = m[mtype] || {};
    mediaId = String(obj.id || '').trim();
    mimeType = String(obj.mime_type || '').trim();
    attachmentName = String(obj.filename || '').trim();
    msgText = String(obj.caption || '').trim();
    mediaSha256 = String(obj.sha256 || '').trim();
    hasMedia = Boolean(mediaId);
    if (!attachmentName && mediaId) {
      const ext = ((mimeType.split(';')[0].split('/')[1]) || 'bin').replace(/[^a-z0-9]/gi, '') || 'bin';
      attachmentName = 'wa_' + mediaId.slice(-8) + '.' + ext;
    }
  } else if (mtype === 'button') {
    msgText = String((m.button && m.button.text) || '');
  } else if (mtype === 'interactive') {
    const inter = m.interactive || {};
    msgText = String(
      (inter.button_reply && inter.button_reply.title) ||
      (inter.list_reply && inter.list_reply.title) ||
      ''
    );
  } else if (mtype === 'location') {
    const loc = m.location || {};
    msgText = 'https://maps.google.com/?q=' + String(loc.latitude || '') + ',' + String(loc.longitude || '');
  } else if (mtype === 'reaction') {
    const react = m.reaction || {};
    msgText = 'Reacted ' + String(react.emoji || '');
    replyToWamid = String(react.message_id || replyToWamid).trim();
  } else {
    msgText = '[' + mtype.charAt(0).toUpperCase() + mtype.slice(1) + ']';
  }

  return {
    phone,
    wa_name: contactsMap[phone] || '',
    wamid,
    direction: 'in',
    msg_type: mtype,
    msg_text: msgText,
    has_media: hasMedia,
    media_id: mediaId,
    attachment_name: attachmentName,
    mime_type: mimeType,
    sha256: mediaSha256,
    reply_to_wamid: replyToWamid,
    is_read: 0,
    status: 'received',
    timestamp: tsRaw,
    msg_timestamp: msgDt,
    raw_json: m,
  };
}

async function processWhatsappWebhookBackground(body) {
  try {
    const entries = Array.isArray(body && body.entry) ? body.entry : [];
    const messages = [];
    const statuses = [];

    for (const entry of entries) {
      const changes = Array.isArray(entry && entry.changes) ? entry.changes : [];
      for (const change of changes) {
        const val = change && change.value;
        if (!val || typeof val !== 'object') continue;

        const contactsMap = {};
        for (const c of Array.isArray(val.contacts) ? val.contacts : []) {
          const d = normalizeWaPhone(c && c.wa_id);
          const cname = String((c && c.profile && c.profile.name) || '').trim();
          if (d && cname) contactsMap[d] = cname;
        }

        for (const m of Array.isArray(val.messages) ? val.messages : []) {
          if (!m || typeof m !== 'object') continue;
          const parsed = parseWaIncomingMessage(m, contactsMap);
          if (parsed) messages.push(parsed);
        }

        for (const st of Array.isArray(val.statuses) ? val.statuses : []) {
          if (!st || typeof st !== 'object') continue;
          const wamid = String(st.id || '').trim();
          const status = String(st.status || '').trim().toLowerCase();
          if (!wamid || !status) continue;
          statuses.push({
            wamid,
            status,
            is_read: status === 'read' ? 1 : 0,
            recipient_id: normalizeWaPhone(st.recipient_id || ''),
            timestamp: Number(st.timestamp || 0),
            raw_json: st,
          });
        }
      }
    }

    if (!messages.length && !statuses.length) {
      console.log('[whatsappwebhook] No messages or statuses in payload');
      return;
    }

    console.log(`[whatsappwebhook] Received incoming msgs=${messages.length}, statuses=${statuses.length}`);

    // 1) Customer incoming messages -> direct forward to WordPress hook immediately
    if (messages.length > 0) {
      const wpRes = await fetch(WP_WHATSAPP_HOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': WP_BROWSER_UA },
        body: JSON.stringify({
          source: 'node-whatsapp',
          messages,
          statuses: [],
        }),
      });
      const wpText = await wpRes.text();
      console.log(`[whatsappwebhook] Direct forwarded customer msgs=${messages.length} -> WP ${wpRes.status}:`, wpText.slice(0, 200));
    }

    // 2) Sent/Delivered/Read/Failed statuses -> store in mudraFirestore queue (no WP flood during bulk sends)
    if (statuses.length > 0) {
      const bestByWamid = new Map();
      for (const st of statuses) {
        const prev = bestByWamid.get(st.wamid);
        const curRank = WA_STATUS_RANK[st.status] || 0;
        const prevRank = prev ? (WA_STATUS_RANK[prev.status] || 0) : -1;
        if (!prev || curRank >= prevRank) {
          bestByWamid.set(st.wamid, st);
        }
      }

      const savedDocIds = [];
      for (const [wamid, st] of bestByWamid.entries()) {
        const docId = safeWaDocId(wamid);
        if (!docId) continue;
        const ref = mudraFirestore.collection(WHATSAPP_STATUS_COLLECTION).doc(docId);
        const snap = await ref.get();
        const existingRank = snap.exists ? (WA_STATUS_RANK[(snap.data() || {}).status] || 0) : -1;
        const newRank = WA_STATUS_RANK[st.status] || 0;

        if (newRank >= existingRank) {
          await ref.set({
            wamid,
            status: st.status,
            is_read: st.is_read,
            recipient_id: st.recipient_id,
            timestamp: st.timestamp,
            rank: newRank,
            raw_json: st.raw_json,
            queued_at_ms: Date.now(),
          }, { merge: true });
          savedDocIds.push(docId);
        }
      }
      console.log(`[whatsappwebhook] Saved ${savedDocIds.length} status doc(s) to Firestore (${mudraServiceAccount.project_id})`);
    }
  } catch (err) {
    console.error('[whatsappwebhook] Background error:', err.message);
  }
}

async function flushWhatsappStatusesBackground(docs, statuses) {
  if (!docs || !docs.length || !statuses || !statuses.length) return;
  try {
    console.log(`[flushwhatsapp] Posting ${statuses.length} statuses to WordPress in background...`);
    const wpRes = await fetch(WP_WHATSAPP_HOOK, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': WP_BROWSER_UA,
      },
      body: JSON.stringify({
        source: 'node-whatsapp-sync',
        messages: [],
        statuses,
      }),
    });

    const wpText = await wpRes.text();
    console.log('[flushwhatsapp] WordPress status:', wpRes.status, wpText.substring(0, 150));

    if (wpRes.ok) {
      for (let i = 0; i < docs.length; i += 400) {
        const batch = mudraFirestore.batch();
        for (const doc of docs.slice(i, i + 400)) {
          batch.delete(doc.ref);
        }
        await batch.commit();
      }
      console.log(`[flushwhatsapp] Deleted ${docs.length} status docs from Firestore (${mudraServiceAccount.project_id})`);
    } else {
      console.error('[flushwhatsapp] WP post failed:', wpRes.status, wpText.slice(0, 200));
    }
  } catch (err) {
    console.error('[flushwhatsapp] Error in background:', err.message);
  }
}

// Sync Hook: GET/POST /flushwhatsapp & /syncwhatsapp (with count) -> Get Firestore docs -> Post array to WP & Delete in background
app.all(['/flushwhatsapp', '/flushwhatsapp/:count', '/syncwhatsapp', '/syncwhatsapp/:count'], async (req, res) => {
  try {
    const rawCount = req.query.count ?? req.params.count ?? (req.body && req.body.count);
    const parsedCount = parseInt(rawCount, 10);
    const limitCount = Number.isInteger(parsedCount) && parsedCount > 0 ? Math.min(500, parsedCount) : 50;

    const snapshot = await mudraFirestore.collection(WHATSAPP_STATUS_COLLECTION).limit(limitCount).get();
    if (snapshot.empty) {
      console.log(`[flushwhatsapp] Queue empty (limit=${limitCount})`);
      return res.status(200).json({ success: true, message: 'empty', count: 0, limit: limitCount });
    }

    const docs = snapshot.docs;
    const statuses = docs.map((doc) => doc.data());

    res.status(200).json({
      success: true,
      message: 'flushing in background',
      count: docs.length,
      limit: limitCount,
    });

    runInBackground(flushWhatsappStatusesBackground(docs, statuses));
  } catch (err) {
    console.error('[flushwhatsapp] Error:', err.message);
    return res.status(200).json({ success: false, error: err.message });
  }
});

app.get(WHATSAPP_WEBHOOK_ROUTES, (req, res) => {
  const mode = String(req.query['hub.mode'] || req.query.hub_mode || '');
  const challenge = String(req.query['hub.challenge'] || req.query.hub_challenge || '');
  const verifyToken = String(req.query['hub.verify_token'] || req.query.hub_verify_token || '');

  if (WA_VERIFY_TOKEN && mode === 'subscribe' && verifyToken !== WA_VERIFY_TOKEN) {
    return res.status(403).type('text/plain').send('Forbidden');
  }
  if (challenge !== '') {
    return res.status(200).type('text/plain').send(challenge);
  }
  return res.status(200).json({ success: true, message: 'WhatsApp webhook endpoint is ready.' });
});

app.post(WHATSAPP_WEBHOOK_ROUTES, (req, res) => {
  res.status(200).send('EVENT_RECEIVED');
  if (req.body && typeof req.body === 'object') {
    runInBackground(processWhatsappWebhookBackground(req.body));
  }
});

// Cors-friendly Meta WhatsApp media downloader fallback for browser UI
app.get('/whatsapp-media', async (req, res) => {
  try {
    const mediaId = String(req.query.media_id || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const token = authHeader.replace(/^Bearer\s+/i, '').trim() || String(req.query.token || WA_TOKEN).trim();
    if (!mediaId || !token) {
      return res.status(400).json({ success: false, message: 'media_id and Bearer token required' });
    }

    const metaRes = await fetch('https://graph.facebook.com/v25.0/' + encodeURIComponent(mediaId), {
      headers: { Authorization: 'Bearer ' + token },
    });
    const metaJson = await metaRes.json();
    if (!metaRes.ok || !metaJson || !metaJson.url) {
      return res.status(metaRes.status || 400).json({ success: false, message: (metaJson && metaJson.error && metaJson.error.message) || 'Media lookup failed' });
    }

    const binRes = await fetch(metaJson.url, {
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!binRes.ok) {
      return res.status(binRes.status).json({ success: false, message: 'Media fetch failed' });
    }
    const buf = Buffer.from(await binRes.arrayBuffer());
    const mime = metaJson.mime_type || binRes.headers.get('content-type') || 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('Server is running on http://localhost:' + PORT);
});
