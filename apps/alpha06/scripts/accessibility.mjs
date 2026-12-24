import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
const origin='https://alpha06.test'
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
const folder=process.env.ALPHA06_CAPTURE_DIR
if(folder)await mkdir(folder,{recursive:true})
try{
 for(const width of [390,1366])for(const theme of ['light','dark']){
  const page=await browser.newPage({viewport:{width,height:850},reducedMotion:'reduce',locale:'en',serviceWorkers:'block'})
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.name))
  await page.routeWebSocket('**/*',ws=>ws.close())
  await page.route('**/*',route=>{
   const u=new URL(route.request().url())
   if(u.origin!==origin)return route.abort()
   if(u.pathname==='/api/market')return route.fulfill({json:{offers:[],loans:[],time:Date.now()}})
   if(u.pathname==='/'||/^\/assets\/[\w.-]+\.(js|css)$/.test(u.pathname)||/^\/[\w-]+\.svg$/.test(u.pathname))
     return route.fulfill({path:'dist'+(u.pathname==='/'?'/index.html':u.pathname)})
   return route.abort()
  })
  await page.addInitScript(value=>{localStorage.theme=value},theme)
  await page.goto(origin+'/#/home')
  const skip=page.getByRole('button',{name:'Skip to content'})
  await skip.waitFor()
  assert.equal(await page.locator('.app').evaluate(el=>el.classList.contains('light')),theme==='light')
  await page.keyboard.press('Tab')
  assert.ok(await skip.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().top>=0))
  await page.keyboard.press('Enter')
  assert.ok(await page.locator('main').evaluate(el=>el===document.activeElement))
  const settings=page.getByRole('button',{name:'Settings',exact:true})
  await settings.focus()
  await page.keyboard.press('Enter')
  const dialog=page.locator('dialog[open]')
  await dialog.waitFor()
  const close=dialog.getByRole('button',{name:'Close',exact:true})
  assert.ok(await close.evaluate(el=>el.offsetWidth>=44&&el.offsetHeight>=44))
  if(folder)await page.screenshot({path:folder+'/settings-'+width+'-'+theme+'.png'})
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  assert.ok(await settings.evaluate(el=>el===document.activeElement))
  await page.goto(origin+'/#/guide')
  await page.getByRole('searchbox').waitFor()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  if(folder)await page.screenshot({path:folder+'/guide-'+width+'-'+theme+'.png'})
  assert.deepEqual(errors,[])
  console.log('Keyboard passed',width,theme)
  await page.close()
 }
}finally{await browser.close()}
