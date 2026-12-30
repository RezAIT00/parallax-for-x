from playwright.sync_api import sync_playwright
from pathlib import Path
from tempfile import TemporaryDirectory
import time,sys
ext=Path(sys.argv[1] if len(sys.argv)>1 else 'extension').resolve()
id1=str((int(time.time()*1000)-1288834974657-3600000)<<22)
id2=str(int(id1)+12)
def article(name,id):
 return f'<article data-testid="tweet"><a href="/{name}/status/{id}"><time>1h</time></a><div role="group" aria-label="4 likes" style="display:flex;width:480px"><button data-testid="reply">2</button><div><button data-testid="like">4</button></div><button>Share</button></div></article>'
with TemporaryDirectory(ignore_cleanup_errors=True) as tmp,sync_playwright() as p:
 c=p.chromium.launch_persistent_context(tmp,channel='chromium',headless=True,args=[f'--disable-extensions-except={ext}',f'--load-extension={ext}'])
 sw=c.service_workers[0] if c.service_workers else c.wait_for_event('serviceworker')
 settings=c.new_page()
 settings.goto(sw.url.rsplit('/',1)[0]+'/report.html')
 def send(kind,**fields):
  result=settings.evaluate("m=>chrome.runtime.sendMessage(m)",dict(type='pulse:'+kind,**fields))
  assert result['ok'],result
  return result
 assert send('dashboard')['settings']['analytics'] is True
 send('settings',settings=dict(analytics=False))
 page=c.new_page()
 page.on('pageerror',lambda e:print(e))
 html='<a data-testid="AppTabBar_Profile_Link" href="/rez">profile</a>'+article('rez',id1)+article('other',id2)+"""<script>
 fetch('/i/api/graphql/a/HomeTimeline');
 const xhr=new XMLHttpRequest();xhr.open('GET','/i/api/graphql/b/SearchTimeline');xhr.send()
 </script>"""
 def route(r):
  if 'graphql' in r.request.url:
   home='Home' in r.request.url
   r.fulfill(json={'data':[{'rest_id':id1 if home else id2,'views':{'count':'12456' if home else '0'}}]})
  else:r.fulfill(content_type='text/html',body=html)
 page.route('**/*',route)
 page.goto('https://x.com/home')
 page.wait_for_timeout(1500)
 print(ascii(page.locator('body').inner_text()))
 total=page.locator('.x-view-pulse-total')
 assert total.count()==2
 assert total.first.locator('span').first.get_attribute('title').endswith('456 views')
 assert total.last.inner_text()=='0'
 assert page.locator('.x-view-pulse-average').count()==0
 assert sw.evaluate("async()=>{const v=(await chrome.storage.local.get('viewPulse')).viewPulse; return !v?.detected && !Object.keys(v?.posts||{}).length}")
 def update(**values):
  send('settings',settings=values)
  page.wait_for_timeout(1000)
 update(showViews=False)
 assert total.count()==0
 update(showViews=True,analytics=True)
 page.locator('.x-view-pulse-average').first.wait_for(timeout=3000)
 assert page.locator('.x-view-pulse-average').count()==1
 assert sw.evaluate("async()=>Object.keys((await chrome.storage.local.get('viewPulse')).viewPulse.posts)")==[id1]
 page.locator('article a').last.evaluate("a=>a.href='/other/status/9999999'")
 page.wait_for_timeout(800)
 assert total.count()==1
 page.locator('[role=group]').last.evaluate("g=>g.setAttribute('aria-label','2 likes, 811 views')")
 page.wait_for_timeout(800)
 assert total.last.inner_text()=='811'
 page.locator('[role=group]').last.evaluate("""g=>g.insertAdjacentHTML('beforeend','<a href="/other/status/9999999/analytics">811</a>')""")
 page.wait_for_timeout(800)
 assert total.count()==1
 ids=[str(int(id1)+i) for i in range(31,36)]
 rows=[article('rez',id).replace('data-testid="like"', 'data-testid="unlike"') for id in ids]
 html='<a data-testid="AppTabBar_Profile_Link" href="/rez">profile</a>'+article('rez',id1)+'<div role="link" tabindex="0">'+rows[0]+'</div>'+rows[1]+rows[2]+"""<script>
 const ids="""+str(ids)+""";
 window.__INITIAL_STATE__={entities:{tweets:{entities:{[ids[1]]:{id_str:ids[1],view_count_info:{count:'678'}}}}}};
 const cards=document.querySelectorAll('article');
 cards[1].__reactFiber$test={memoizedProps:{tweet:{id_str:ids[4],views:{count:'999'}}},return:{memoizedProps:{tweet:{id_str:ids[0],views:{count:'456'}}}}};
 fetch('/i/api/graphql/a/UserTweets');
 </script>"""
 def profile(r):
  r.fulfill(json={'data':{'entries':[{'rest_id':id1,'views':{'count':'98100'}},{'rest_id':ids[2],'legacy':{'views':{'count':'812'}}},{'rest_id':ids[3],'views':{'count':'937'}}]}})
 page.route('**/graphql/a/UserTweets',profile)
 page.goto('https://x.com/rez')
 page.wait_for_timeout(1200)
 page.evaluate("row=>document.body.insertAdjacentHTML('beforeend',row)",rows[3])
 page.wait_for_timeout(900)
 labels=page.locator('.x-view-pulse-total > span:first-child').all_text_contents()
 print('Profile counts:',labels,flush=True)
 assert labels==['98.1K','456','678','812','937']
 assert page.locator('.x-view-pulse-average').count()==5
 assert sw.evaluate("async()=>Object.keys((await chrome.storage.local.get('viewPulse')).viewPulse.posts).length")==5
 # X's own analytics page gives an instant trend, without any request from the extension.
 minute=int(time.time()*1000)//60000*60000
 items=[dict(timestamp=str(minute-i*60000),engagement_type='Displayed',count=12 if i<18 else 4) for i in range(60)]
 asked=[]
 def chart(r):
  asked.append(r.request.url)
  r.fulfill(json={'data':{'tweet_result_by_rest_id':{'result':{'uec_instant_refresh':{'items':items}}}}})
 page.route('**/graphql/q/postDetailsProviderRealtimeDataQuery**',chart)
 profile_html=html
 html="""<h1>Post analytics</h1><script>fetch('/i/api/graphql/q/postDetailsProviderRealtimeDataQuery?variables='+encodeURIComponent(JSON.stringify({restId:'"""+id1+"""',granularity:'OneMinute'})))</script>"""
 page.goto('https://x.com/i/account_analytics/content/'+id1)
 page.wait_for_timeout(1200)
 assert len(asked)==1
 html=profile_html
 page.goto('https://x.com/rez')
 page.wait_for_timeout(1000)
 page.evaluate("row=>document.body.insertAdjacentHTML('beforeend',row)",rows[3])
 page.wait_for_timeout(900)
 badge=page.locator('.x-view-pulse-average').first
 print('X chart badge:',ascii(badge.inner_text()),flush=True)
 assert '720/hr' in badge.inner_text() and badge.get_attribute('data-signal')=='Rising'
 assert 'X analytics' in badge.get_attribute('title')
 c.route('**/*',lambda r:r.fulfill(content_type='text/html',body='chart'))
 with c.expect_page() as opened:badge.click()
 opened.value.wait_for_url('**/i/account_analytics/content/'+id1,timeout=5000)
 opened.value.close()
 update(showPace=False,showEngagement=True)
 assert '%' in page.locator('.x-view-pulse-average').first.inner_text()
 update(analytics=False)
 assert page.locator('.x-view-pulse-average').count()==0 and total.count()==5
 assert sw.evaluate("async()=>Object.keys((await chrome.storage.local.get('viewPulse')).viewPulse.posts).length")==5
 print('PASS')
 c.close()

