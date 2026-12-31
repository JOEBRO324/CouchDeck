# Small web pages for trying Couch Deck's browser against, served from this PC. 127.0.0.1 and localhost count as two
# different sites, so a frame from one in the other is a real frame from another site.
import http.server, sys
P = int(sys.argv[1])
H = "<!doctype html><meta charset=utf-8><style>body{margin:0;font:22px Segoe UI,sans-serif;background:#fff;color:#223}main{padding:40px}a,button,input,select,textarea{font:inherit}</style>"
REC = "<script>window.ev=[];for(const t of ['mousedown','click','keydown','input','change','submit'])addEventListener(t,e=>ev.push([t,e.isTrusted,(e.target.id||e.target.localName||''),e.key||'']),true)</script>"
PAGES = {
  '/form': f"""{H}<title>A form</title>{REC}<main><h1>A page with everything to press</h1>
<p><a id=link href=/plain?one>A link to another page</a></p><p><button id=b onclick="this.textContent='Pressed'">Press me</button></p>
<p><input id=i placeholder="Your name" style="width:400px;height:44px"></p><p><select id=s style="width:300px;height:44px"><option>Apples<option>Pears<option disabled>Plums<option>Cherries</select></p>
<iframe id=f src="http://localhost:{P}/frame" style="width:700px;height:200px;border:2px solid #88a"></iframe></main><div style="height:3000px;background:linear-gradient(#fff,#9bd)"></div>""",
  '/frame': f"{H}{REC}<div style='padding:16px;height:900px;background:#eef'><a id=fl href=/plain?frame>A link in a frame</a><br><br><input id=fi placeholder='In a frame' style='width:300px;height:44px'></div>",
  '/video': H + """<title>A video</title><style>body{background:#123}video{display:block;margin:30px auto;width:960px;height:540px;background:#000}</style><video id=v autoplay muted></video><p style="color:#fff;text-align:center">Some words under the video</p><script>
const c=document.createElement('canvas');c.width=640;c.height=360;const x=c.getContext('2d');let n=0;setInterval(()=>{const g=x.createLinearGradient(0,0,640,360);g.addColorStop(0,'hsl('+n%360+' 80% 50%)');g.addColorStop(1,'hsl('+(n+90)%360+' 80% 40%)');x.fillStyle=g;x.fillRect(0,0,640,360);x.fillStyle='#fff';x.font='bold 90px sans-serif';x.fillText('Video '+n,120,210);n++},33);v.srcObject=c.captureStream(30);</script>""",
  '/ads': f"""{H}<title>Ads</title><main><h1>A page with ads</h1><div class="adsbygoogle" id=a1 style="height:90px;background:#fc0">AD 1</div><div id="google_ads_iframe_1" style="height:90px;background:#f80">AD 2</div><p id=t>The story</p></main><script>window.r={{}};
for(const [k,u] of [['gpt','https://securepubads.g.doubleclick.net/tag/js/gpt.js'],['syn','https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'],['ok','/ok.js']]){{const s=document.createElement('script');s.src=u;s.onload=()=>r[k]='loaded';s.onerror=()=>r[k]='blocked';document.head.append(s)}}</script>""",
  '/talk': f"{H}<title>Boxes</title><main><h1>Boxes</h1><button id=c onclick=\"r=confirm('Do you want to go on?')\">Ask</button> <button id=m onclick=\"navigator.mediaDevices.getUserMedia({{audio:true}}).then(()=>r='mic',e=>r=e.name)\">Microphone</button></main><script>var r=null</script>",
  '/full': f"{H}<title>Full screen</title><main><button id=b onclick=\"d.requestFullscreen()\">Full screen</button><div id=d style='background:#284;color:#fff;padding:50px'>This goes full screen</div></main>",
}
class S(http.server.BaseHTTPRequestHandler):
  def do_GET(s):
    p = s.path.split('?')[0]
    js = p.endswith('.js')
    if p == '/file': kind, b = 'application/octet-stream', b'x' * 50000
    else: kind, b = ('text/javascript', b'1') if js else ('text/html; charset=utf-8', PAGES.get(p, f"{H}<title>Plain {s.path}</title><main><h1>Plain page</h1><p>{s.path}</p></main>").encode())
    s.send_response(200); s.send_header('Content-Type', kind); s.send_header('Content-Length', str(len(b)))
    if p == '/file': s.send_header('Content-Disposition', 'attachment; filename="a file.bin"')
    s.end_headers(); s.wfile.write(b)
  def log_message(s, *a): pass
http.server.ThreadingHTTPServer(('127.0.0.1', P), S).serve_forever()
