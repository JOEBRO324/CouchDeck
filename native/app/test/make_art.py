"""Made-up games with drawn covers, for pictures and measurements: make_art.py <folder> [how many games]"""
import random, math, json, colorsys, sys, os
out_dir=os.path.abspath(sys.argv[1]); os.makedirs(out_dir,exist_ok=True)
many=int(sys.argv[2]) if len(sys.argv)>2 else 0
from PIL import Image, ImageDraw, ImageFont, ImageFilter
names=["Ashen Crown","Neon Drift 2088","Harvest Hollow","Tide of Embers","Hollow Lantern","Starfall Outpost","The Glass Forest","Iron Meridian","Little Kingdoms","Moonlit Rally","Pixel Dungeon Club","Quiet Harbor","Red Canyon Run","Skyward Isles","Subterra","Thornwood","Under Two Suns","Velvet Heist","Winter Circuit","Zephyr Knights","Orbital Mechanic","Beacon Hill","Copper & Clay","Deep Signal"]
src=["Steam"]*12+["Epic","Epic","GOG","GOG","Xbox","Xbox","EA","Battle.net","Custom","Ubisoft","Steam","Steam"]
import glob
fp=[x for x in ("C:/Windows/Fonts/seguibl.ttf",) if os.path.exists(x)] or [x for x in glob.glob("/usr/share/fonts/**/*",recursive=True) if "Inter" in x and x.endswith(("ttf","otf","ttc"))]
def font(s):
    return ImageFont.truetype(sorted(fp)[0],s)
def art(i,w,h,title):
    r=random.Random(i*7+3); hue=r.random()
    c=lambda dh,s,v:tuple(int(x*255) for x in colorsys.hsv_to_rgb((hue+dh)%1,s,v))
    im=Image.new("RGB",(w,h)); d=ImageDraw.Draw(im)
    a,b=c(0,.75,.28),c(.12,.7,.95)
    for y in range(h):
        t=y/h; d.line([(0,y),(w,y)],fill=tuple(int(a[k]+(b[k]-a[k])*t**1.4) for k in range(3)))
    m=min(w,h); cx,cy=w*r.uniform(.3,.7),h*r.uniform(.3,.5); R=m*r.uniform(.14,.24)
    glow=Image.new("RGB",(w,h)); gd=ImageDraw.Draw(glow); gd.ellipse([cx-R*1.6,cy-R*1.6,cx+R*1.6,cy+R*1.6],fill=c(.15,.4,.6))
    glow=glow.filter(ImageFilter.GaussianBlur(R*.8)); 
    from PIL import ImageChops
    im=ImageChops.add(im,glow); d=ImageDraw.Draw(im); d.ellipse([cx-R,cy-R,cx+R,cy+R],fill=c(.15,.25,1))
    for l in range(4):
        base=h*(.55+l*.12); pts=[(0,h)]; ph=r.random()*6; n=60
        for k in range(n+1):
            x=k*w/n; y=base+math.sin(k*.18*(1+l*.3)+ph)*m*.05+math.sin(k*.53+ph*2)*m*.025+ (abs((k*7+i*3)%11-5)*m*.008 if i%2 else 0)
            pts.append((x,y))
        pts.append((w,h)); d.polygon(pts,fill=c(.02*l,.8,.42-l*.1))
    if title:
        s=int(w*.15)
        words=title.upper().split(); ft=font(s)
        while max(d.textlength(x,font=ft) for x in words)>w*.86: s-=2; ft=font(s)
        y=h*.70-(len(words)*s*1.05)/2
        for x in words:
            d.text(((w-d.textlength(x,font=ft))/2,y),x,font=ft,fill=(255,255,255)); y+=s*1.05
    return im
out=[]
import time
now=int(time.time()*1000)
for i,n in enumerate(names):
    p=os.path.join(out_dir,f"c{i}.jpg"); q=os.path.join(out_dir,f"h{i}.jpg")
    art(i,600,900,n).save(p,quality=88); art(i,1920,1080,None).save(q,quality=85)
    s=src[i]; pre={"Steam":"steam","Epic":"epic","GOG":"gog","Xbox":"xbox","EA":"ea","Battle.net":"bnet","Custom":"manual","Ubisoft":"ubisoft"}[s]
    g=dict(id=f"{pre}:{1000+i}",name=n,source=s,cover="" if i in(16,20) else p,hero=q,last=now-int((i*0.7)*86400000) if i<14 else 0,playtime=(i*5371)%90000,size=(i*3+4)*10**9,launch="x")
    if s=="Custom": g["id"]="manual:"+n
    out.append(g)
out[5]["install"]=dict(kind="installing",pct=42)
for k in range(3): out.append(dict(id=f"stream:{k}",name=["Cavern Kings","Northern Star","Paper Pilots"][k],source="Stream",cover=os.path.join(out_dir,f"c{k+3}.jpg"),hero=os.path.join(out_dir,f"h{k+3}.jpg"),stream=True,launch="x"))
for i in range(len(out),many):
    p=os.path.join(out_dir,f"c{i}.jpg"); art(i,600,900,f"Game {i}").save(p,quality=88)
    out.append(dict(id=f"steam:{5000+i}",name=f"Game {i}",source="Steam",cover=p,hero=os.path.join(out_dir,f"h{i%24}.jpg"),last=0,playtime=i*100,size=10**9,launch="x"))
json.dump(out,open(os.path.join(out_dir,"games.json"),"w"))
