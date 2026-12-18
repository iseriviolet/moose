// Optional regeneration from the external icon master. No changes to the in-app mark.
import { createRequire } from 'node:module'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const sharp = createRequire(import.meta.url)('sharp')
const dest = fileURLToPath(new URL('../icons/',import.meta.url))
const master = readFileSync(join(dest,'favicon.svg'),'utf8')
const shape = master.match(/<path [^>]+\/>/)[0]
const peach = master.match(/<rect fill="([^"]+)"/)[1]
const save = (file,data) => {
  const path = join(dest,file)
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,data)
}
function raster(size, kind='desktop') {
  const mask = kind==='adaptive'
  const radius = kind==='round' ? 16 : kind==='square' ? 0 : 7
  const density = mask ? .568 : kind==='round' ? .81 : kind==='square' ? .89 : 1
  const background = mask ? '' : `<rect width="32" height="32" rx="${radius}" fill="${peach}"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">${background}<g transform="translate(16 16) scale(${density}) translate(-16 -16)">${shape}</g></svg>`
  return sharp(Buffer.from(svg)).ensureAlpha().png().toBuffer()
}
function ico(frames) {
  const dir=Buffer.alloc(6+frames.length*16)
  dir.writeUInt16LE(1,2)
  dir.writeUInt16LE(frames.length,4)
  let offset=dir.length
  frames.forEach(([size,data],i)=>{
    const start=6+i*16
    // ICO uses a zero byte for the 256-pixel dimension.
    dir[start]=dir[start+1]=size%256
    dir.writeUInt16LE(1,start+4)
    dir.writeUInt16LE(32,start+6)
    dir.writeUInt32LE(data.length,start+8)
    dir.writeUInt32LE(offset,start+12)
    offset+=data.length
  })
  return Buffer.concat([dir,...frames.map(([,png])=>png)])
}
const frames=[]
for(const size of [32,16,24,48,64,128,256]) frames.push([size,await raster(size)])
save('icon.ico',ico(frames))
save('favicon.ico',ico(frames.filter(([size])=>size<=48)))
for(const [size,file] of [[32,'32x32.png'],[128,'128x128.png'],[256,'128x128@2x.png'],[512,'icon.png'],[1024,'master.png']]) save(file,await raster(size))
save('apple-touch-icon.png',await raster(180,'square'))
const root='android/res/'
for(const [density,factor] of [['mdpi',1],['hdpi',1.5],['xhdpi',2],['xxhdpi',3],['xxxhdpi',4]]) {
  const folder=root+'mipmap-'+density+'/'
  save(folder+'ic_launcher.png',await raster(48*factor))
  save(folder+'ic_launcher_round.png',await raster(48*factor,'round'))
  save(folder+'ic_launcher_foreground.png',await raster(108*factor,'adaptive'))
}
save(root+'values/moose_icon_colors.xml',`<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="moose_launcher_background">${peach}</color>
</resources>
`)
for(const name of ['ic_launcher','ic_launcher_round']) {
  for(const api of [26,33]){
    const mono=api===33?'  <monochrome android:drawable="@mipmap/ic_launcher_foreground" />\n':''
    save(root+'mipmap-anydpi-v'+api+'/'+name+'.xml',`<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/moose_launcher_background" />
  <foreground android:drawable="@mipmap/ic_launcher_foreground" />
${mono}</adaptive-icon>
`)
  }
}
console.log('Built favicon, touch, Android and desktop launcher files from icons/favicon.svg.')
