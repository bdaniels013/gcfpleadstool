import { Client as PgClient } from 'pg'
import { createHmac } from 'crypto'

function parseCookie(h){
  const out = {}
  if(!h) return out
  h.split(';').forEach(p=>{ const i = p.indexOf('='); if(i>0){ const k = p.slice(0,i).trim(); const v = p.slice(i+1).trim(); out[k]=v } })
  return out
}
function isAuthed(req){
  const secret = process.env.SESSION_SECRET || ''
  const cookie = parseCookie(req.headers.cookie || '')
  const token = cookie.session || ''
  if(!secret || !token) return false
  const i = token.lastIndexOf('.')
  if(i<=0) return false
  const data = token.slice(0,i)
  const sig = token.slice(i+1)
  const expect = createHmac('sha256', secret).update(data).digest('base64url')
  return sig === expect
}

async function ensureLeadsTable(){
  try {
    const conn = process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL
    if (conn) {
      const cfg = pgConfigFromUrl(conn)
      const client = cfg ? new PgClient(cfg) : new PgClient({ connectionString: conn, ssl: { rejectUnauthorized: false, require: true } })
      await client.connect()
      await client.query('CREATE TABLE IF NOT EXISTS leads (id serial primary key, phone text unique not null, contact_name text, organization_name text, organization_type text, city text, county text, title text, email text)')
      try { await client.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS name text') } catch(_){}
      try { await client.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS organization text') } catch(_){}
      try { await client.query('UPDATE leads SET contact_name = COALESCE(contact_name, name)') } catch(_){}
      try { await client.query('UPDATE leads SET organization_name = COALESCE(organization_name, organization)') } catch(_){}
      try {
        await client.query('INSERT INTO leads(contact_name, phone, organization_name) SELECT name, phone, brokerage FROM agents ON CONFLICT (phone) DO NOTHING')
      } catch (_) {}
      await client.end()
    }
  } catch (_) { /* ignore */ }
}

function readJson(req){
  return new Promise((resolve)=>{
    let data=''
    req.on('data', (chunk)=>{ data += chunk })
    req.on('end', ()=>{
      try { resolve(JSON.parse(data || '{}')) } catch { resolve({ __parse_error: true }) }
    })
  })
}

export default async function handler(req, res) {
  if(!isAuthed(req)){ res.status(401).json({ error: 'unauthorized' }); return }
  await ensureLeadsTable()

  if (req.method === 'GET') {
    try {
      const conn = process.env.POSTGRES_URL || process.env.POSTGRES_URL_NON_POOLING
      const cfg = pgConfigFromUrl(conn)
      const client = cfg ? new PgClient(cfg) : new PgClient({ connectionString: conn, ssl: { rejectUnauthorized: false, require: true } })
      await client.connect()
      const r = await client.query('SELECT COALESCE(contact_name,name) AS contact_name, phone, COALESCE(organization_name,organization) AS organization_name, organization_type, city, county, title, email FROM leads ORDER BY contact_name NULLS LAST, organization_name NULLS LAST')
      await client.end()
      res.status(200).json(r.rows)
    } catch (_) { res.status(200).json([]) }
    return
  }
  if (req.method === 'POST') {
    try {
      const body = await readJson(req)
      if (body && body.__parse_error) { res.status(400).json({ error: 'invalid_body' }); return }
      const items = Array.isArray(body) ? body : [body]
      const inserted = []
      const conn = process.env.POSTGRES_URL || process.env.POSTGRES_URL_NON_POOLING
      const cfg = pgConfigFromUrl(conn)
      const client = cfg ? new PgClient(cfg) : new PgClient({ connectionString: conn, ssl: { rejectUnauthorized: false, require: true } })
      await client.connect()
      for (const it of items) {
        const phoneRaw = String(it.phone || '').replace(/\D/g, '')
        let phone = phoneRaw
        if (phone.length === 11 && phone.startsWith('1')) phone = phone.slice(1)
        if (phone.length !== 10) continue
        const contact_name = String(it.contact_name || it.name || 'Unknown').trim()
        const organization_name = String(it.organization_name || it.organization || '').trim()
        const organization_type = String(it.organization_type || it.org_type || '').trim()
        const city = String(it.city || '').trim()
        const county = String(it.county || '').trim()
        const title = String(it.title || '').trim()
        const email = String(it.email || '').trim()
        await client.query('INSERT INTO leads(phone, contact_name, organization_name, organization_type, city, county, title, email) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (phone) DO UPDATE SET contact_name=EXCLUDED.contact_name, organization_name=EXCLUDED.organization_name, organization_type=EXCLUDED.organization_type, city=EXCLUDED.city, county=EXCLUDED.county, title=EXCLUDED.title, email=EXCLUDED.email', [phone, contact_name, organization_name, organization_type, city, county, title, email])
        inserted.push({ phone, contact_name, organization_name, organization_type, city, county, title, email })
      }
      await client.end()
      res.status(200).json({ inserted })
      return
    } catch (e) {
      console.error('leads POST error', e && e.message ? e.message : e)
      res.status(500).json({ error: 'server_error' })
      return
    }
  }
  res.status(405).json({ error: 'method_not_allowed' })
}
function pgConfigFromUrl(conn){
  try{
    const u = new URL(String(conn || '').trim())
    return {
      host: u.hostname,
      port: Number(u.port) || 5432,
      database: (u.pathname || '/postgres').slice(1),
      user: decodeURIComponent(u.username || ''),
      password: decodeURIComponent(u.password || ''),
      ssl: { rejectUnauthorized: false, require: true }
    }
  }catch(_){ return null }
}
