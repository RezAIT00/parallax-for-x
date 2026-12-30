from playwright.sync_api import sync_playwright
from pathlib import Path
from tempfile import TemporaryDirectory
import sys
ext=Path(sys.argv[1] if len(sys.argv)>1 else 'extension').resolve()
out=Path('screens')
out.mkdir(exist_ok=True)
with TemporaryDirectory(ignore_cleanup_errors=True) as tmp,sync_playwright() as p:
 c=p.chromium.launch_persistent_context(tmp,channel='chromium',headless=True,args=[f'--disable-extensions-except={ext}',f'--load-extension={ext}'])
 sw=c.service_workers[0] if c.service_workers else c.wait_for_event('serviceworker')
 base=sw.url.rsplit('/',1)[0]+'/'
 errors=[]
 page=c.new_page()
 page.on('pageerror',lambda e: errors.append(str(e)))
 page.set_default_timeout(3500)
 page.set_viewport_size(dict(width=410,height=600))
 page.goto(base+'popup.html')
 def snap(name):
  page.wait_for_timeout(350)
  print(name,page.evaluate('[document.body.scrollWidth,document.body.scrollHeight]'),errors)
  page.screenshot(path=str(out/(name+'.png')),full_page=True)
 page.wait_for_selector('#dashboard')
 page.evaluate("chrome.runtime.sendMessage({type:'pulse:settings',settings:{analytics:false}})")
 page.wait_for_selector('#enable-analytics')
 snap('start')
 page.click('#enable-analytics')
 page.wait_for_selector('#dashboard')
 snap('empty')
 page.evaluate("""async()=>{
 const {viewPulse:v}=await chrome.storage.local.get('viewPulse');
 v.detected='northstudio';
 const names=['Light through the canopy. A real-time forest, built from scratch.','Exploring a city where every window tells a story.','From a pencil sketch to an interactive world in a weekend.','Making water look like glass. A short lighting study.','One more look at the new camera controls.'];
 names.forEach((text,i)=>{
 const createdAt=Date.now()-(i*0.4+4)*3600000;
 const id=String(BigInt(Math.floor(createdAt)-1288834974657)<<22n);
 const samples=Array.from({length:41},(_,j)=>({t:Math.floor(createdAt+(Date.now()-createdAt-5000)*(j+1)/41),views:Math.round((8500+1500*Math.cos(i))*(j+1)/(4+i*2)*(1+.14*Math.sin(j/7+i)+.022*Math.cos(j/2))),spread:0}));
 v.posts[id]={id,handle:v.detected,text,createdAt,samples,engagement:{likes:1254-230*i,quotes:19-i,replies:83-i*12,reposts:112-i*10,bookmarks:321-i*70}};
 });
 await chrome.storage.local.set({viewPulse:v});
 }""")
 page.reload()
 page.wait_for_selector('#focus')
 snap('analytics')
 page.click('#select-post')
 snap('picker')
 page.keyboard.press('Escape')
 page.click('#settings-toggle')
 snap('settings')
 page.click('#settings button[type=submit]')
 page.wait_for_selector('#focus')
 page.goto(base+'report.html')
 page.set_viewport_size(dict(width=1360,height=900))
 page.wait_for_selector('tbody tr')
 snap('report')
 assert page.locator('tbody tr').count()==5
 page.locator('#legend button').first.click()
 assert page.locator('tbody input:checked').count()==2
 page.locator('tbody input').last.check()
 assert page.locator('tbody input:checked').count()==3
 page.click('#customize')
 page.locator('#choices label').filter(has_text='15m gain').click()
 page.click('#choose button:text("Done")')
 assert '15m gain' in page.locator('thead').inner_text()
 page.fill('#search','glass')
 assert page.locator('tbody tr').count()==1
 with page.expect_download() as download:page.click('#export')
 assert 'glass' in download.value.path().read_text(encoding='utf8')
 page.fill('#search','')
 page.click('th button:text("Views")')
 page.select_option('#window','1')
 page.locator('canvas').press('ArrowRight')
 assert page.locator('#tip').is_visible()
 page.goto(base+'popup.html')
 page.click('#settings-toggle')
 page.click('#clear')
 page.click('#confirm-clear')
 page.wait_for_timeout(300)
 assert sw.evaluate("async()=>Object.keys((await chrome.storage.local.get('viewPulse')).viewPulse.posts).length")==0
 assert not errors,errors
 print('PASS')
 c.close()

