'use strict'

const express = require('express')
const { Client } = require('pg')
const { MongoClient } = require('mongodb')
const fs = require('fs')
const path = require('path')

const app = express()
const port = process.env.PORT || 3000

const POSTGRES_URI = process.env.POSTGRES_URI
const MONGO_CP_URI = process.env.MONGO_CP_URI
const MONGO_AP_URI = process.env.MONGO_AP_URI
const SHARED_STATE_PATH = process.env.SHARED_STATE_PATH || '/shared/state'

// Ensure shared state dir exists
fs.mkdirSync(SHARED_STATE_PATH, { recursive: true })

let pg
let mongoCp
let mongoAp

async function initPostgres() {
  pg = new Client({ connectionString: POSTGRES_URI })
  await pg.connect()
}

async function ensureMongoCpReplicaSet(client) {
  try {
    const admin = client.db('admin')
    const status = await admin.command({ replSetGetStatus: 1 }).catch(() => null)
    if (!status) {
      await admin.command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: 'mongo-cp:27017' }] } })
    }
  } catch (_) {
    // ignore; may already be initiated
  }
}

async function initMongo() {
  mongoCp = new MongoClient(MONGO_CP_URI, { retryWrites: true, w: 'majority' })
  await mongoCp.connect()
  await ensureMongoCpReplicaSet(mongoCp)

  mongoAp = new MongoClient(MONGO_AP_URI, { retryWrites: true, w: 1 })
  await mongoAp.connect()
}

function htmlPage(body) {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CAP - App A (Observador)</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 2rem; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; }
    .card { border: 1px solid #ddd; border-radius: 8px; padding: 1rem; }
    button { padding: .5rem 1rem; border-radius: 6px; border: 1px solid #888; background: #f5f5f5; cursor: pointer; }
    pre { background: #111; color: #0f0; padding: .5rem; border-radius: 6px; min-height: 120px; }
  </style>
</head>
<body>
  <h1>Teorema CAP - App A</h1>
  <p>Esta app muestra errores de <b>Consistencia</b> (C), <b>Disponibilidad</b> (A) y <b>Partición</b> (P) individualmente.</p>
  <div class="grid">
    <div class="card">
      <h3>Consistencia (C)</h3>
      <p>Verifica invariante en Mongo AP (suma de cuentas = 100)</p>
      <button onclick="run('consistency')">Verificar Consistencia</button>
      <pre id="consistency"></pre>
    </div>
    <div class="card">
      <h3>Disponibilidad (A)</h3>
      <p>Inserta en Postgres con timeout corto. Un lock activo debe fallar.</p>
      <button onclick="run('availability')">Probar Disponibilidad</button>
      <pre id="availability"></pre>
    </div>
    <div class="card">
      <h3>Partición (P)</h3>
      <p>Simula partición para Mongo AP mediante toggle desde App B.</p>
      <button onclick="run('partition')">Probar Partición</button>
      <pre id="partition"></pre>
    </div>
  </div>
  <script>
    async function run(kind){
      const pre = document.getElementById(kind)
      pre.textContent = 'Ejecutando...'
      try{
        const res = await fetch('/check/' + kind)
        const data = await res.json()
        pre.textContent = JSON.stringify(data, null, 2)
      }catch(e){
        pre.textContent = String(e)
      }
    }
  </script>
</body>
</html>`
}

app.get('/', (_req, res) => {
  res.type('html').send(htmlPage(''))
})

app.get('/check/availability', async (_req, res) => {
  const client = pg
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL statement_timeout = '2000ms'")
    await client.query('INSERT INTO availability_test DEFAULT VALUES')
    await client.query('COMMIT')
    res.json({ ok: true, message: 'Inserción OK (A no afectada)' })
  } catch (err) {
    try { await client.query('ROLLBACK') } catch (_) {}
    res.status(503).json({ ok: false, kind: 'A', error: err.message })
  }
})

app.get('/check/consistency', async (_req, res) => {
  try {
    const db = mongoAp.db('cap_ap')
    const col = db.collection('accounts_ap')
    const docs = await col.find({}).toArray()
    const total = docs.reduce((s, d) => s + (d.balance || 0), 0)
    const consistent = total === 100
    res.status(consistent ? 200 : 409).json({ ok: consistent, kind: 'C', total, details: docs })
  } catch (err) {
    res.status(500).json({ ok: false, kind: 'C', error: err.message })
  }
})

app.get('/check/partition', async (_req, res) => {
  const flag = path.join(SHARED_STATE_PATH, 'partition_ap_on')
  const partitionOn = fs.existsSync(flag)
  if (partitionOn) {
    return res.status(504).json({ ok: false, kind: 'P', error: 'Simulada: red particionada hacia Mongo AP' })
  }
  try {
    const db = mongoAp.db('cap_ap')
    const col = db.collection('ping')
    const now = new Date()
    await col.insertOne({ at: now })
    res.json({ ok: true, message: 'Mongo AP accesible (sin partición)' })
  } catch (err) {
    res.status(504).json({ ok: false, kind: 'P', error: err.message })
  }
})

async function start() {
  // Wait for DBs
  const delay = (ms) => new Promise(r => setTimeout(r, ms))
  let attempts = 0
  while (attempts < 30) {
    try { await initPostgres(); break } catch { attempts++; await delay(1000) }
  }
  attempts = 0
  while (attempts < 30) {
    try { await initMongo(); break } catch { attempts++; await delay(1000) }
  }

  app.listen(port, () => console.log(`App A escuchando en :${port}`))
}

start().catch((e) => {
  console.error(e)
  process.exit(1)
})


