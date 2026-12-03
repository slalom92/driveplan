import json, random
from playwright.sync_api import sync_playwright
API = 'https://script.google.com/macros/s/TEST/exec'
random.seed(3)
names = ['김민수','김민지','이지아','박서준','최하은','정우진','강도윤','조서아','윤하린','장시우','임지호','한예린','오준서','서지안']
students = []
for i,n in enumerate(names):
    lat = 37.495 + random.random()*0.03; lng = 127.02 + random.random()*0.04
    if n=='김민지': lat,lng = students[0]['lat'], students[0]['lng']   # 형제 같은 주소
    students.append({'row': i+2, 'name': n, 'dest': f'서울 강남구 테헤란로 {100+i*7} {101+i}동', 'boarded': i < 9, 'lat': None if n=='서지안' else lat, 'lng': None if n=='서지안' else lng})
students[1]['dest'] = students[0]['dest']
calls = []
def handle(route, req):
    b = json.loads(req.post_data or '{}'); calls.append(b['action'])
    if b['action']=='list': body={'ok':True,'warnings':[],'students':students}
    elif b['action']=='save': body={'ok':True,'warnings':[],'saved':len(b['checked'])}
    elif b['action']=='matrix': body={'ok':True,'warnings':[],'mode':'none'}
    else: body={'ok':True,'point':{'lat':37.5,'lng':127.03}}
    route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin':'*'}, body=json.dumps(body))
with sync_playwright() as p:
    b = p.chromium.launch()
    for label, vp in [('mobile', {'width':390,'height':844}), ('desktop', {'width':1280,'height':860})]:
        ctx = b.new_context(viewport=vp, device_scale_factor=2 if label=='mobile' else 1, geolocation={'latitude':37.5, 'longitude':127.03}, permissions=['geolocation'], locale='ko-KR')
        ctx.add_init_script(f"localStorage.setItem('hawon.settings', JSON.stringify({{apiUrl:'{API}', token:'t', app:'naver', via:5}}))")
        page = ctx.new_page(); errs=[]
        page.on('pageerror', lambda e: errs.append(str(e))); page.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
        logs=[]; page.on('console', lambda m: logs.append(m.text) if m.type=='info' else None)
        page.route(API+'*', handle)
        page.goto('http://localhost:8765/'); page.wait_for_selector('.stu')
        page.wait_for_timeout(300)
        page.screenshot(path=f'/tmp/{label}_1_pick.png', full_page=False)
        page.click('#btnMake'); page.wait_for_selector('.stop'); page.wait_for_timeout(300)
        page.screenshot(path=f'/tmp/{label}_2_route.png', full_page=(label=='desktop'))
        page.click('#btnGo'); page.wait_for_timeout(300)
        page.screenshot(path=f'/tmp/{label}_3_active.png')
        print(label, 'go label:', page.inner_text('#btnGo'))
        page.click('[data-act=legDone]'); page.wait_for_timeout(200)
        print(label, 'after legDone:', page.inner_text('#btnGo'))
        print(label, 'errors:', errs, 'calls:', calls)
        print(label, 'nav url:', [l for l in logs if 'nmap' in l][:1])
        ctx.close()
    b.close()
