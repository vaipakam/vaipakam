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
  const status=page.locator('.featuredMarkets > p[role=status]')
  assert.ok(await status.evaluate(el=>parseFloat(getComputedStyle(el).paddingInlineStart)>=16))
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
  await page.goto(origin+'/#/markets')
  const sort=page.locator('.sort select')
  if(await sort.evaluate(el=>getComputedStyle(el).appearance==='base-select')){
    const previous=await sort.inputValue()
    await sort.click()
    await page.waitForFunction(()=>document.querySelector('.sort select:open'))
    if(folder)await page.screenshot({path:folder+'/open-sort-'+width+'-'+theme+'.png'})
    await page.keyboard.press('Escape')
    assert.equal(await sort.inputValue(),previous)
  }
  await sort.selectOption('Name')
  for (const language of ['es','fr','de','ta','hi','zh','ja','ko','ar','en']) {
    // The Settings button's accessible name changes with the selected language.
    await page.locator('header .icon[aria-haspopup=dialog]').last().click()
    await dialog.locator('.locale summary').click()
    await dialog.locator('.languageOptions button[lang="'+language+'"]').click()
    assert.equal(await page.locator('html').getAttribute('lang'),language)
    assert.equal(await page.evaluate(()=>document.documentElement.dir==='rtl'),language==='ar')
    assert.equal(await dialog.locator('.appearance').getAttribute('aria-label')==='Appearance',language==='en')
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    if(folder)await page.screenshot({path:folder+'/preferences-'+language+'-'+width+'-'+theme+'.png'})
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'detached'})
    if(folder)await page.screenshot({path:folder+'/markets-'+language+'-'+width+'-'+theme+'.png',fullPage:true})
    assert.equal(await sort.inputValue(),'Name')
    assert.equal(await sort.getAttribute('aria-label')==='Sort markets',language==='en')
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  }
  assert.deepEqual(errors,[])
  console.log('Keyboard passed',width,theme)
  await page.close()
 }
}finally{await browser.close()}
