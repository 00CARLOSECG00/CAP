'use strict'

const express = require('express')
const { Client } = require('pg')
const { MongoClient } = require('mongodb')
const fs = require('fs')
const path = require('path')

const app = express()
const port = process.env.PORT || 4000

const POSTGRES_URI = process.env.POSTGRES_URI
const MONGO_AP_URI = process.env.MONGO_AP_URI
const SHARED_STATE_PATH = process.env.SHARED_STATE_PATH || '/shared/state'

fs.mkdirSync(SHARED_STATE_PATH, { recursive: true })

let pg
let mongoAp

// State for running jobs
let availabilityLock = { active: false, client: null }
let inconsistencyJob = { active: false, timer: null }

async function initClients() {
  pg = new Client({ connectionString: POSTGRES_URI })
  await pg.connect()
  mongoAp = new MongoClient(MONGO_AP_URI, { retryWrites: true, w: 1 })
  await mongoAp.connect()
}

function page(state) {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CAP - App B (Inductor)</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 2rem; }
    .row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; }
    .card { border: 1px solid #ddd; border-radius: 8px; padding: 1rem; }
    button { padding: .5rem 1rem; border-radius: 6px; border: 1px solid #888; background: #f5f5f5; cursor: pointer; }
    .on { background: #ffe8e8; }
  </style>
</head>
<body>
  <h1>Teorema CAP - App B</h1>
  <div class="row">
    <div class="card ${state.availability ? 'on' : ''}">
      <h3>Bloquear Disponibilidad (A)</h3>
      <p>Abre transacción y lock exclusivo en Postgres hasta detener.</p>
      <form method="post" action="/availability/start"><button ${state.availability?'disabled':''}>Empezar</button></form>
      <form method="post" action="/availability/stop"><button ${state.availability?'':'disabled'}>Detener</button></form>
    </div>
    <div class="card ${state.inconsistency ? 'on' : ''}">
      <h3>Romper Consistencia (C) en Mongo AP</h3>
      <p>Bucle de updates no atescriptionsómicos (suma debe desviarse de 100).</p>
      <form method="post" action="/inconsistency/start"><button ${state.inconsistency?'disabled':''}>Empezar</button></form>
      <form method="post" action="/inconsistency/stop"><button ${state.inconsistency?'':'disabled'}>Detener</button></form>
    </div>
    <div class="card ${state.partition ? 'on' : ''}">
      <h3>Simular Partición (P) hacia Mongo AP</h3>
      <p>Crea/elimina flag compartido para que App A falle su acceso.</p>
      <form method="post" action="/partition/on"><button ${state.partition?'disabled':''}>Activar</button></form>
      <form method="post" action="/partition/off"><button ${state.partition?'':'disabled'}>Desactivar</button></form>
    </div>
  </div>
</body>
</html>`
}

app.use(express.urlencoded({ extended: true }))

app.get('/', (_req, res) => {
  const flag = path.join(SHARED_STATE_PATH, 'partition_ap_on')
  const state = {
    availability: availabilityLock.active,
    inconsistency: inconsistencyJob.active,
    partition: fs.existsSync(flag)
  }
  res.type('html').send(page(state))
})

// Availability lock controls
app.post('/availability/start', async (_req, res) => {
  if (availabilityLock.active) return res.redirect('/')
  availabilityLock.client = new Client({ connectionString: POSTGRES_URI })
  await availabilityLock.client.connect()
  availabilityLock.active = true
  ;(async () => {
    try {
      await availabilityLock.client.query('BEGIN')
      await availabilityLock.client.query('LOCK TABLE availability_test IN ACCESS EXCLUSIVE MODE')
      // Hold until stop
      while (availabilityLock.active) {
        await new Promise(r => setTimeout(r, 1000))
      }
    } catch (_) {
      // ignore
    } finally {
      try { await availabilityLock.client.query('ROLLBACK') } catch {}
      try { await availabilityLock.client.end() } catch {}
      availabilityLock.client = null
    }
  })()
  res.redirect('/')
})

app.post('/availability/stop', async (_req, res) => {
  availabilityLock.active = false
  res.redirect('/')
})

// Inconsistency generator for Mongo AP
async function seedAccountsAp() {
  const db = mongoAp.db('cap_ap')
  const col = db.collection('accounts_ap')
  await col.deleteMany({})
  await col.insertMany([
    { _id: 'A', balance: 50 },
    { _id: 'B', balance: 50 }
  ])
}

app.post('/inconsistency/start', async (_req, res) => {
  if (inconsistencyJob.active) return res.redirect('/')
  await seedAccountsAp()
  inconsistencyJob.active = true
  inconsistencyJob.timer = setInterval(async () => {
    if (!inconsistencyJob.active) return
    try {
      const db = mongoAp.db('cap_ap')
      const col = db.collection('accounts_ap')
      // Non-atomic transfer: read-modify-write in parallel without transaction
      const a = await col.findOne({ _id: 'A' })
      const b = await col.findOne({ _id: 'B' })
      const delta = Math.random() < 0.5 ? 1 : -1
      // Overlapping writes cause lost updates and total drift
      await Promise.all([
        col.updateOne({ _id: 'A' }, { $set: { balance: a.balance - delta } }),
        col.updateOne({ _id: 'B' }, { $set: { balance: b.balance + delta } })
      ])
    } catch (_) { /* ignore */ }
  }, 50)
  res.redirect('/')
})

app.post('/inconsistency/stop', async (_req, res) => {
  inconsistencyJob.active = false
  if (inconsistencyJob.timer) clearInterval(inconsistencyJob.timer)
  inconsistencyJob.timer = null
  res.redirect('/')
})

// Partition toggle via shared flag
app.post('/partition/on', (_req, res) => {
  const flag = path.join(SHARED_STATE_PATH, 'partition_ap_on')
  fs.writeFileSync(flag, '1')
  res.redirect('/')
})

app.post('/partition/off', (_req, res) => {
  const flag = path.join(SHARED_STATE_PATH, 'partition_ap_on')
  if (fs.existsSync(flag)) fs.unlinkSync(flag)
  res.redirect('/')
})

async function start() {
  const delay = (ms) => new Promise(r => setTimeout(r, ms))
  let attempts = 0
  while (attempts < 30) {
    try { await initClients(); break } catch { attempts++; await delay(1000) }
  }
  app.listen(port, () => console.log(`App B escuchando en :${port}`))
}

start().catch((e)=>{ console.error(e); process.exit(1) })


