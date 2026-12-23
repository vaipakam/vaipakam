import { readdirSync, statSync } from 'node:fs'
import assert from 'node:assert/strict'
const files=readdirSync('dist/assets')
for(const panel of ['Markets','CreateOrder','Channels']) {
 const chunk=files.find(name=>name.startsWith(panel+'-') && name.endsWith('.js'))
 assert.ok(chunk,panel+' should load on demand')
 console.log(panel,statSync('dist/assets/'+chunk).size,'bytes')
}
