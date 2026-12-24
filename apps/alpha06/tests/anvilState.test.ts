import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, delimiter } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { withAnvilState } from '../scripts/anvilState.mjs'

test('each local node has a private cache and successful teardown keeps other evidence',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'alpha06 isolated test '))
  t.after(()=>rm(parent,{recursive:true,force:true}))
  const archive=join(parent,'previous.tar.zst')
  await writeFile(archive,'kept')
  await writeFile(join(parent,'anvil'),'#!/bin/sh\nprintf "%s\\n" "$@"\n',{mode:0o700})
  const before=process.env.PATH
  let root=''
  await withAnvilState(async env=>{
    root=env.ALPHA06_ANVIL_RUN
    assert.equal(env.HOME,process.env.HOME)
    assert.equal(env.ALPHA06_ORIGINAL_PATH,before)
    assert.equal(process.env.PATH,before)
    // Only the delegated executable is a stand-in. Exercise the actual launcher.
    const launch=()=>execFileSync('anvil',['--load-state','fixture with spaces'],{
      encoding:'utf8',env:{...env,ALPHA06_ORIGINAL_PATH:parent+delimiter+before},
    }).trim().split('\n')
    const first=launch()
    assert.equal(first[0],'--cache-path')
    assert.ok(first[1].startsWith(join(root,'node.')))
    assert.deepEqual(first.slice(2),['--load-state','fixture with spaces'])
    assert.notEqual(first[1],launch()[1])
    await writeFile(join(first[1],'sample'),'owned')
    await symlink(archive,join(root,'linked'))
    assert.ok(existsSync(first[1]))
  })
  assert.ok(!existsSync(root))
  assert.equal(await readFile(archive,'utf8'),'kept')
})

test('failed rehearsals and missing nodes leave their directories for inspection',async t=>{
  for(const fail of [true,false]){
    let root=''
    await assert.rejects(withAnvilState(async env=>{
      root=env.ALPHA06_ANVIL_RUN
      t.after(()=>rm(root,{recursive:true,force:true}))
      await writeFile(join(root,'diagnostic'),'local')
      if(fail)throw Error('fixture failed')
    }),fail?/fixture failed/:/No isolated Anvil/)
    assert.equal(await readFile(join(root,'diagnostic'),'utf8'),'local')
  }
})

test('a replaced directory is never followed during cleanup',async t=>{
  const other=await mkdtemp(join(tmpdir(),'alpha06-neighbour-'))
  t.after(()=>rm(other,{recursive:true,force:true}))
  await writeFile(join(other,'node.other'),'kept')
  await assert.rejects(withAnvilState(async env=>{
    const root=env.ALPHA06_ANVIL_RUN
    await rename(root,join(other,'original'))
    await symlink(other,root,'dir')
    t.after(()=>rm(root))
  }),/directory changed/)
  assert.equal(await readFile(join(other,'node.other'),'utf8'),'kept')
})

test('an interrupted runner reports its own retained state before the suite starts',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'alpha06-interruption-'))
  t.after(()=>rm(temp,{recursive:true,force:true}))
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import { withAnvilState } from './scripts/anvilState.mjs'
    import { writeSync } from 'node:fs'
    await withAnvilState(async env=>{
      writeSync(1,env.ALPHA06_ANVIL_RUN)
      process.kill(process.pid,'SIGTERM')
      await new Promise(resolve=>setTimeout(resolve,5000))
    })
  `],{env:{PATH:process.env.PATH,TMPDIR:temp},encoding:'utf8',timeout:10000})
  assert.equal(child.signal,'SIGTERM')
  const root=child.stdout.trim()
  assert.ok(root && existsSync(root))
  assert.ok(child.stderr.includes('Anvil state for this run: '+root+'\n'))
})
