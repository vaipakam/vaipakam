import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const fixture = {
  number: '0x4649ae8',
  hash: '0x6cb02c7aa7eafcdcf502bd8b3e0ef8d5a30faaa6e7726b1747fa7a1fc896c1a0',
}
// Evaluation only. The workflow still records the release fixture above.
export const candidate = {
  number: '0x4a0affe',
  hash: '0x9052c428be85f740f728b587bda14dc8a1698736933f2b401dfcb0d37f1443dc',
}
const ttl = 6 * 60 * 60 * 1000
const readOnly =
  /^eth_(chainId|blockNumber|get(BlockByNumber|BlockByHash|StorageAt|Balance|TransactionCount|Code|Proof|TransactionByHash|TransactionReceipt))$/
const quantity = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i
const word = /^0x[\da-f]{64}$/i
const digest = (value) => createHash('sha256').update(value).digest('hex')

// Anvil 1.8 sends EIP-1898 block hashes. Share the height cache only for
// the verified fork itself. Forward the original selector on a miss.
function cacheParams(params, block) {
  if (!Array.isArray(params)) return params
  const ref = params.at(-1)
  if (ref?.blockHash === block.hash && Object.keys(ref).length === 1)
    return [...params.slice(0, -1), block.number]
  return params
}

// Only exact-height account reads are reusable. Never persist requests, IDs,
// provider errors, mutable tags, full transactions, receipts or local writes.
function reusable({ method, params }, height) {
  if (!Array.isArray(params) || !/^0x[\da-f]{40}$/i.test(params[0])) return
  if (method === 'eth_getStorageAt') {
    if (params.length === 3 && /^0x[\da-f]{1,64}$/i.test(params[1]) && params[2] === height) return word
  } else if (params.length === 2 && params[1] === height) {
    if (method === 'eth_getCode') return /^0x(?:[\da-f]{2})*$/i
    if (method === 'eth_getBalance' || method === 'eth_getTransactionCount') return quantity
  }
}

function validateHeader(block) {
  if (!block || !quantity.test(block.number) || !Number.isSafeInteger(Number(block.number)) || !word.test(block.hash))
    throw Error('Archive returned an invalid block')
  return block
}

export async function forkCache({
  read,
  recent = false,
  evaluate = false,
  chain = 84532,
  now = Date.now,
  root = process.env.ALPHA06_FORK_CACHE_DIR || join(homedir(), '.cache', 'vaipakam', 'alpha06'),
}) {
  if (![84532, 421614, 97].includes(chain) || (!recent && chain !== 84532)) throw Error('Unsupported fork network')
  if (evaluate && recent) throw Error('Candidate and recent modes are separate')
  const stats = { hits: 0, upstream: 0 }
  const call = async (method, params = []) => {
    stats.upstream++
    const reply = await read({ jsonrpc: '2.0', id: 1, method, params })
    if (reply.jsonrpc !== '2.0' || reply.id !== 1 || reply.error || reply.result == null)
      throw Error('Archive unavailable for ' + method)
    return reply.result
  }
  const checkChain = async () => {
    if (Number(await call('eth_chainId')) !== chain)
      throw Error(chain === 84532 ? 'Expected Base Sepolia archive' : 'Expected archive for chain ' + chain)
  }
  await checkChain()
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(root, chain + '-v1.sqlite'))
  try {
    db.exec(`PRAGMA busy_timeout=5000;
 PRAGMA journal_mode=WAL;
 PRAGMA synchronous=NORMAL;
 CREATE TABLE IF NOT EXISTS reads(hash TEXT,key TEXT,result TEXT,checksum TEXT,PRIMARY KEY(hash,key));
 CREATE TABLE IF NOT EXISTS recent(id INTEGER PRIMARY KEY,height TEXT,hash TEXT,selected INTEGER);`)
    const start = now()
    const header = async (height) => validateHeader(await call('eth_getBlockByNumber', [height, false]))
    const matches = (block, ref) => block.number === ref.number && block.hash === ref.hash
    let block
    if (!recent) {
      const pin = evaluate ? candidate : fixture
      if (evaluate && BigInt((await header('finalized')).number) < BigInt(pin.number))
        throw Error('Candidate not finalized')
      block = await header(pin.number)
      if (!matches(block, pin)) throw Error('Regression block identity changed')
    } else {
      const previous = db.prepare('SELECT height AS number,hash,selected FROM recent WHERE id=1').get()
      if (previous && start >= previous.selected && start - previous.selected < ttl && quantity.test(previous.number)) {
        const candidate = await header(previous.number)
        if (matches(candidate, previous)) block = candidate
      }
      if (!block) {
        block = await header('finalized')
        if (!quantity.test(block.timestamp) || Math.abs(start - Number(block.timestamp) * 1000) >= ttl)
          throw Error('Archive finalized head is stale')
        db.prepare('INSERT OR REPLACE INTO recent VALUES(1,?,?,?)').run(block.number, block.hash, start)
        db.prepare('DELETE FROM reads WHERE hash NOT IN (?,?)').run(fixture.hash, block.hash)
      }
    }
    const get = db.prepare('SELECT result,checksum FROM reads WHERE hash=? AND key=?')
    const put = db.prepare('INSERT OR REPLACE INTO reads VALUES(?,?,?,?)')
    // Keep new reads private to this run until the archive confirms the
    // chain and block again. Never publish a partially verified batch.
    const pending = new Map()
    const one = async (request) => {
      const { method, id } = request
      const params = cacheParams(request.params, block)
      const validate = reusable({ method, params }, block.number)
      let key
      if (validate) {
        key = digest(JSON.stringify([chain, block.number, block.hash, method, params]))
        const cached = pending.get(key) ?? get.get(block.hash, key)
        if (cached && validate.test(cached.result) && digest(key + cached.result) === cached.checksum) {
          stats.hits++
          return { jsonrpc: '2.0', id, result: cached.result }
        }
      }
      stats.upstream++
      const reply = await read(request)
      if (reply.id !== id || reply.jsonrpc !== '2.0') throw Error('Unexpected archive reply')
      if (
        method === 'eth_getBlockByNumber' &&
        request.params?.[0] === block.number &&
        !matches(validateHeader(reply.result), block)
      )
        throw Error('Fork block changed')
      if (validate && !reply.error && typeof reply.result === 'string' && validate.test(reply.result)) {
        pending.set(key, { result: reply.result, checksum: digest(key + reply.result) })
      }
      return reply
    }
    return {
      block,
      stats,
      async relay(body) {
        const batch = Array.isArray(body) ? body : [body]
        if (!batch.length || !batch.every((r) => r && typeof r.method === 'string' && readOnly.test(r.method)))
          throw Error('Expected read-only archive requests')
        const replies = await Promise.all(batch.map(one))
        return Array.isArray(body) ? replies : replies[0]
      },
      async verify() {
        await checkChain()
        if (!matches(await header(block.number), block)) {
          throw Error('Fork block changed during rehearsal')
        }
        db.exec('BEGIN IMMEDIATE')
        try {
          if (!recent || db.prepare('SELECT hash FROM recent WHERE id=1').get()?.hash === block.hash) {
            for (const [key, { result, checksum }] of pending) put.run(block.hash, key, result, checksum)
          }
          db.exec('COMMIT')
          pending.clear()
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
      close: () => db.close(),
    }
  } catch (error) {
    db.close()
    throw error
  }
}
