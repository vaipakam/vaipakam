import { execFileSync,spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve,join } from 'node:path'
import { tmpdir } from 'node:os'
import { evidence } from './releaseReport.mjs'

const root=resolve(process.env.ALPHA06_REPORT_DIR || tmpdir())
mkdirSync(root,{recursive:true})
const folder=mkdtempSync(join(root,'alpha06-rehearsal-'))
console.log('Report folder', folder)
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim()
const revision=git('rev-parse','HEAD')
const steps=[]
const report={revision,started:new Date().toISOString(),steps,scope:'Local Anvil only. Submitted hashes may belong to reverted snapshots. Service evidence is local. Live deployment and delivery require separate verification.'}
const save=()=>writeFileSync(join(folder,'results.json'),JSON.stringify(report,null,2))
async function run(script){
  const step={script,status:'running'}
  steps.push(step)
  save()
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('npm',['run','--silent',script],{env:{...process.env,ALPHA06_CAPTURE_DIR:folder},stdio:['ignore','pipe','inherit']})
    let out=''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{out+=chunk;process.stdout.write(chunk)})
    child.on('error',reject)
    child.on('close',code=>code===0?resolve(out):reject(Error(script+' failed')))
  })
  if(script==='test:fresh')report.anvil=evidence(output)
  if(script==='dashboard')writeFileSync(join(folder,'networks.html'),output)
  step.status='passed'
  save()
}
try{
  if(git('status','--porcelain','--untracked-files=normal','--',':/'))throw Error('Commit pending workspace changes before recording evidence.')
  for(const script of ['test','test:wave9','build','test:panels','test:keyboard','test:wallet-modes','test:channels','test:fresh'])await run(script)
  if(process.argv.includes("--services")){
    if(process.env.KEEPER_E2E_REUSE_FIXTURE==="1")throw Error("Release evidence requires a fresh service deployment")
    await run("test:services")
    report.services="Local indexer, periodic reminders and keeper settlement. Simulated Telegram transport."
  }
  if(process.env.ALPHA06_NETWORK_REPORT==='1')await run('dashboard')
  report.screens=readdirSync(folder).filter(name=>/^[a-zA-Z0-9_-]+\.png$/.test(name)).sort()
  if(!report.screens.length)throw Error('Screenshots missing')
  if(git('rev-parse','HEAD')!==revision||git('status','--porcelain','--untracked-files=normal','--',':/'))throw Error('Source changed during rehearsal')
  report.result='passed'
}catch(e){
  if(steps.at(-1)?.status==='running')steps.at(-1).status='failed'
  report.result='failed'
  process.exitCode=1
  console.error(e.message)
}finally{
  report.finished=new Date().toISOString()
  save()
  const list=steps.map(s=>'<li>'+s.script+' · '+s.status+'</li>').join('')
  const pictures=(report.screens??[]).map(s=>'<a href="'+s+'"><img loading="lazy" alt="'+s+'" src="'+s+'">'+s+'</a>').join('')
  writeFileSync(join(folder,'index.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Alpha06 rehearsal</title>
  <style>body{background:#0b131a;color:#e4f5ff;font:16px/1.6 system-ui;margin:4vw;overflow-wrap:anywhere}a{color:#74e4c2}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:16px}img{width:100%;height:230px;object-fit:contain;display:block;background:#172533}</style>
  <h1>Alpha06 rehearsal · ${report.result}</h1><p>${revision} · ${report.finished}</p><p>${report.scope}</p><p>${report.services??""}</p><ul>${list}</ul>
  <p><a href="results.json">Checks, browser cases and transaction references</a> ${steps.some(s=>s.script==='dashboard' && s.status==='passed')?'<a href="networks.html">Network snapshot</a>':''}</p><main>${pictures}</main></html>`)
}
