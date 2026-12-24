// Generate the transparent icon and the no-WebGL hero from the same 3D scene.
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright')
const { buildSync } = require('esbuild')
const root = path.resolve(__dirname, '..')
async function render() {
  const script = buildSync({
    entryPoints:[path.join(root, 'src/midnight/wolf.js')],
    bundle:true,write:false,format:'iife',globalName:'wolf'
  }).outputFiles[0].text
  const browser = await chromium.launch({
    executablePath:process.env.LSRSHELL || undefined,
    args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']
  })
  try {
    const page = await browser.newPage()
    page.on('pageerror',err=>{throw err})
    await page.setContent('<canvas style="width:1600px;height:1600px"></canvas>')
    await page.addScriptTag({content:script})
    const source = fs.readFileSync(path.join(root,'public/Media/lsr-wolf.png')).toString('base64')
    const files = await page.evaluate(async source=>{
      const reference = new Image()
      reference.src='data:image/png;base64,'+source
      await reference.decode()
      const canvas=document.querySelector('canvas')
      const draw=wolf.createCrest(canvas,reference,{icon:true})
      draw(2.2,0,0,0,0,0)
      const outputs={}
      for(const [file,size] of [['wolf.webp',1600],['wolf.png',400],['wolf-icon.png',80]]){
        const image=document.createElement('canvas')
        image.width=image.height=size
        const ctx=image.getContext('2d')
        ctx.imageSmoothingQuality='high'
        ctx.drawImage(canvas,0,0,size,size)
        const solid=ctx.getImageData(size/2,size/2,1,1).data
        if(solid[3]<100 || solid[2]<50 || ctx.getImageData(1,1,1,1).data[3])throw Error('Invalid render '+file)
        outputs[file]=image.toDataURL(file.endsWith('webp')?'image/webp':'image/png',.96).split(',')[1]
      }
      draw.dispose()
      return outputs
    },source)
    for(const [file,value] of Object.entries(files)){
      const bytes=Buffer.from(value,'base64')
      fs.writeFileSync(path.join(root,'public',file),bytes)
      console.log(file,bytes.length)
    }
  } finally {await browser.close()}
}
render().catch(e=>{console.error(e); process.exitCode=1})
