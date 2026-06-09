// scripts/build-map-data.js
// REUSABLE TEMPLATE BUILD SCRIPT
// -----------------------------------------------------------------------------
// Discovers the tables in your Airtable base automatically, so table
// names/labels can differ on every project with NO code changes. The only
// per-project configuration lives in Netlify environment variables.
//
// Required env vars (set per site in Netlify):
//   AIRTABLE_TOKEN     pat...   scopes needed: data.records:read AND schema.bases:read
//   AIRTABLE_BASE_ID   app...
//
// Optional env vars (all per site, still no code changes):
//   AIRTABLE_TABLE_IDS   comma-separated tbl... IDs to read ONLY those tables
//                        (omit to read every table in the base)
//   AIRTABLE_LAT_FIELD   exact column name for latitude  (if auto-detect misses it)
//   AIRTABLE_LNG_FIELD   exact column name for longitude
//   AIRTABLE_NAME_FIELD  exact column name for the pin's display name
//
// Runs on Node 18+ (Netlify NODE_VERSION=20). Uses native fetch — no npm
// dependencies required, so you can remove "airtable" from package.json.

const fs = require('fs');
const path = require('path');

const TOKEN   = process.env.AIRTABLE_TOKEN;
const BASE_ID = process.env.AIRTABLE_BASE_ID;
const ONLY    = (process.env.AIRTABLE_TABLE_IDS || '')
                  .split(',').map(s => s.trim()).filter(Boolean);

if (!TOKEN || !BASE_ID) {
  console.error('Missing AIRTABLE_TOKEN or AIRTABLE_BASE_ID environment variable.');
  process.exit(1);
}

const API = 'https://api.airtable.com/v0';
const headers = { Authorization: `Bearer ${TOKEN}` };

// ---- Flexible field detection: any optional env override is tried first ----
const LAT_FIELDS  = [process.env.AIRTABLE_LAT_FIELD,  'Latitude', 'Lat', 'latitude', 'lat'].filter(Boolean);
const LNG_FIELDS  = [process.env.AIRTABLE_LNG_FIELD,  'Longitude', 'Lng', 'Long', 'longitude', 'lng', 'long'].filter(Boolean);
const NAME_FIELDS = [process.env.AIRTABLE_NAME_FIELD, 'Property Name', 'Listing Name', 'Name',
                     'Tenant Name', 'Buyer Name', 'Client Name', 'Title'].filter(Boolean);

function pick(fields, candidates) {
  for (const k of candidates) {
    const v = fields[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// ---- Step 1: discover every table in the base (Metadata API) ----
async function listTables() {
  const res = await fetch(`${API}/meta/bases/${BASE_ID}/tables`, { headers });
  if (!res.ok) {
    const body = await res.text();
    if (res.status === 403) {
      throw new Error(
        'Metadata API returned 403. Your token likely lacks the "schema.bases:read" ' +
        'scope. Add it in Airtable (Developer hub > Personal access tokens) and redeploy.'
      );
    }
    throw new Error(`Metadata API ${res.status}: ${body}`);
  }
  const data = await res.json();
  return data.tables || [];
}

// ---- Step 2: pull all records for a table (handles pagination) ----
async function fetchRecords(tableId) {
  let records = [];
  let offset;
  do {
    const url = new URL(`${API}/${BASE_ID}/${tableId}`);
    url.searchParams.set('pageSize', '100');
    if (offset) url.searchParams.set('offset', offset);
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`Records ${res.status} for ${tableId}: ${await res.text()}`);
    const data = await res.json();
    records = records.concat(data.records || []);
    offset = data.offset;
  } while (offset);
  return records;
}

// ---- Step 3: turn rows with coordinates into pins ----
(async () => {
  console.log(`Discovering tables in base ${BASE_ID}...`);
  let tables = await listTables();
  if (ONLY.length) tables = tables.filter(t => ONLY.includes(t.id));

  if (!tables.length) {
    console.warn('No tables to read. Check AIRTABLE_TABLE_IDS or base permissions.');
  } else {
    console.log(`Tables to read: ${tables.map(t => t.name).join(', ')}`);
  }

  const pins = [];
  for (const t of tables) {
    const records = await fetchRecords(t.id);
    let added = 0;
    let sampleFields = null;

    for (const r of records) {
      const f = r.fields || {};
      if (!sampleFields) sampleFields = Object.keys(f);

      const lat = num(pick(f, LAT_FIELDS));
      const lng = num(pick(f, LNG_FIELDS));
      if (lat === null || lng === null) continue; // skip rows without coordinates

      pins.push({
        id: r.id,
        layer: slug(t.name),          // table name -> machine-friendly layer key
        category: t.name,             // table name -> human-readable label
        name: pick(f, NAME_FIELDS) || '(unnamed)',
        lat,
        lng,
        fields: f,                    // raw fields so map.html can render anything
      });
      added++;
    }

    console.log(
      `[${t.name}] ${records.length} record(s); ` +
      `fields: ${(sampleFields || []).join(', ') || '—'}; ` +
      `${added} pin(s) added.`
    );
  }

  const outDir = path.join(__dirname, '..', 'public');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'map-data.json');
  fs.writeFileSync(outFile, JSON.stringify(pins, null, 2));
  console.log(`Wrote ${pins.length} pin(s) to ${outFile}`);
})().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
