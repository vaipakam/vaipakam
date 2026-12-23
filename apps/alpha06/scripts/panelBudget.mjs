import {readdirSync,statSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'

export function panelChunks(files) {
  return ['Markets','CreateOrder','Channels'].map(panel=>{
    const chunk=files.find(name=>name.startsWith(panel+'-') && name.endsWith('.js'))
    assert.ok(chunk,panel+' should load on demand')
    return chunk
  })
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  for(const chunk of panelChunks(readdirSync('dist/assets')))
    console.log(chunk,statSync('dist/assets/'+chunk).size,'bytes')
}
