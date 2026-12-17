"""Compose the English Mac App Store gallery from the web campaign and shipping UI captures."""
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "promoweb/public/assets"
ARTWORK = ROOT / "promoweb/artwork"
OUT = ROOT / "macosappstore/screenshots"
S = 2
WHITE = "#f5f5f7"
BODY = "#c5c5d0"
SIZE = (2560, 1600)
ICC = (ROOT / "macosappstore/screenshot-sRGB.icc").read_bytes()


def pixels(box):
    return tuple(round(x * S) for x in box)


@lru_cache
def font(size, weight):
    face = ImageFont.truetype(str(ASSETS / "dm-sans-latin-wght-normal.woff2"), size * S)
    face.set_variation_by_axes([weight])
    return face


def ambient():
    image = Image.new("RGB", SIZE, "#060608")
    for center, color, width, height in [
        ((120, -110), "#182631", 650, 550),
        ((1230, 120), "#241c26", 650, 560),
    ]:
        glow = Image.radial_gradient("L").point(lambda v: max(0, 198 - v))
        glow = glow.resize(pixels((width * 2, height * 2)), Image.Resampling.BILINEAR)
        image.paste(color, pixels((center[0]-width, center[1]-height, center[0]+width, center[1]+height)), glow)
    return image


def write(image, text, x, y, size, weight=500, color=WHITE, centered=False, accent=False):
    face = font(size, weight)
    # The website's large display face uses tight tracking. Place the glyphs with pair kerning.
    tracking = -size * S * (0.047 if size >= 55 else 0.017)
    advances = [face.getlength(text[i:i+2]) - face.getlength(text[i+1:i+2]) + tracking for i in range(len(text))]
    width = round(sum(advances) - tracking + size * S * .09)
    mask = Image.new("L", (width, round(size * S * 1.65)))
    pen = size * S * .035
    draw = ImageDraw.Draw(mask)
    for c, advance in zip(text, advances):
        draw.text((round(pen), size*S), c, font=face, fill=255, anchor="ls")
        pen += advance
    x = round(x*S - (width/2 if centered else 0))
    top = round((y-size)*S)
    if accent:
        row = Image.new("RGB", (1001, 1))
        colors = [(0,(159,202,255)),(.47,(201,183,251)),(.75,(241,189,215)),(1,(255,212,169))]
        for (start, a),(end,b) in zip(colors,colors[1:]):
            for col in range(round(start*1000),round(end*1000)+1):
                ratio=(col/1000-start)/(end-start)
                row.putpixel((col,0),tuple(round(v+(w-v)*ratio) for v,w in zip(a,b)))
        fill = row.resize(mask.size,Image.Resampling.BILINEAR)
        image.paste(fill,(x,top),mask)
    else:
        image.paste(color,(x,top,x+width,top+mask.height),mask)


def brand(image, center=False):
    face=font(17,650)
    title="Phone as a Second Monitor"
    start = (1280-(34+18+face.getlength(title)/S))/2 if center else 60
    icon=Image.open(ASSETS/"app-icon.png").convert("RGBA").resize(pixels((34,34)),Image.Resampling.LANCZOS)
    image.paste(icon,pixels((start,41)),icon)
    write(image,title,start+52,64,17,650)


def surface(image, content, x, y, width, radius=12, frame=1):
    w=round(width*S); h=round(content.height*w/content.width)
    r=radius*S; border=frame*S; origin=pixels((x,y))
    shadow=Image.new("L",image.size)
    ImageDraw.Draw(shadow).rounded_rectangle((origin[0]-6,origin[1]+17,origin[0]+w+6,origin[1]+h+23),r,fill=190)
    image.paste((0,0,0),(0,0,*image.size),shadow.filter(ImageFilter.GaussianBlur(17*S)))
    mask=Image.new("L",(w,h))
    ImageDraw.Draw(mask).rounded_rectangle((0,0,w-1,h-1),r,fill=255)
    tile = content.convert("RGB").resize((w,h),Image.Resampling.LANCZOS)
    if frame:
        ImageDraw.Draw(tile).rounded_rectangle((0,0,w-1,h-1),r,outline="#57555f",width=border)
    image.paste(tile,origin,mask)


def save(image,name):
    image.save(OUT/name,icc_profile=ICC,optimize=True)


def workspace():
    image=ambient()
    brand(image,center=True)
    write(image,"Your phone.",640,170,89,730,centered=True)
    write(image,"A second monitor.",640,263,98,730,centered=True,accent=True)
    write(image,"Drag a Mac window onto your phone over Wi-Fi.",640,324,25,480,BODY,True)
    scene=Image.open(ASSETS/"alpine-workspace.webp").convert("RGB")
    # Show the shipping Mac controls over the editor, with the contact sheet on the other display.
    connected=Image.open(OUT/"mac-connected.png")
    surface(scene,connected.crop((202,39,1078,461)),152,76,157,radius=3,frame=0)
    size=pixels((1146,458))
    scene=scene.resize(size,Image.Resampling.LANCZOS)
    edge=Image.new("L",(1,size[1]))
    edge.putdata([round(255*min(1,y/42,(size[1]-1-y)/72)) for y in range(size[1])])
    side=Image.new("L",(size[0],1))
    side.putdata([round(255*min(1,x/78,(size[0]-1-x)/78)) for x in range(size[0])])
    fade=ImageChops.multiply(edge.resize(size),side.resize(size))
    image.paste(scene,pixels((67,340)),fade)
    save(image,"store-01-workspace.png")


def pairing():
    image=ambient()
    brand(image)
    write(image,"Scan to",60,201,98,730)
    write(image,"connect.",60,294,98,730,accent=True)
    write(image,"Open the QR link on your phone.",61,365,25,480,BODY)
    write(image,"Approve the connection on your Mac.",61,402,25,480,BODY)
    # The mobile viewer was captured using the same inactive code as the Mac screenshot.
    phone=Image.open(OUT/"phone-pairing.png")
    surface(image,phone,869,174,342,radius=21,frame=2)
    mac=Image.open(ASSETS/"mac-pairing.webp")
    # Keep the matching QR code and address, ending above the old network permission tip.
    surface(image,mac.crop((0,0,876,420)),319,442,548,radius=11)
    save(image,"store-02-pair.png")


def touch():
    image=ambient()
    brand(image)
    write(image,"Tap, type,",60,319,90,730)
    write(image,"right-click.",60,410,90,730,accent=True)
    write(image,"Open the edge menu to use",62,480,27,480,BODY)
    write(image,"keyboard shortcuts or bring",62,519,27,480,BODY)
    write(image,"up the Dock.",62,558,27,480,BODY)
    shot=Image.open(ARTWORK/"viewer-menu.webp")
    surface(image,shot,548,158,666,radius=21,frame=2)
    write(image,"Earthrise photograph by NASA / Bill Anders",881,714,14,450,"#b8b8c3",centered=True)
    save(image,"store-03-control.png")


if __name__ == "__main__":
    workspace()
    pairing()
    touch()
