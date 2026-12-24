import {cx,cy,span,plates} from './wolf-plates'

// Project the same beveled wolf render onto each plate on low-power devices.
export function wolfFall(art,wake,signal){
 const image=art.querySelector('img'),canvas=art.querySelector('.scrub')
 const w=canvas.width,h=canvas.height
 const field=346
 const tiles=plates.map(plate=>{
  const path=new Path2D()
  plate.points.forEach(([u,v],i)=>i?path.lineTo(u,v):path.moveTo(u,v))
  path.closePath()
  const xs=plate.points.map(p=>p[0]),ys=plate.points.map(p=>p[1])
  const box=[Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys)]
  return {...plate,path,box}
 })
 image.addEventListener('load',wake,{once:true,signal})
 let ctx,drawn=-1
 return (progress,enabled)=>{
  const frame=enabled?Math.round(progress*60):0
  if(frame===drawn||!image.naturalWidth)return
  drawn=frame
  art.classList.toggle('splitting',!!frame)
  if(!frame)return
  ctx??=canvas.getContext('2d')
  if(!ctx)return
  ctx.clearRect(0,0,w,h)
  const p=frame/60,t=Math.min(1,p/.37),peel=t*t*(3-2*t)
  for(const {x,y,dx,dy,turn,twist,release,path,box} of tiles){
   const f=Math.max(0,(p-release)*2),tilt=.28*peel+1.65*f*f
   const py=y+dy*peel+485*f*f
   if(py>660)continue
   ctx.save()
   ctx.translate(w/2,h/2)
   ctx.scale(w/span,w/span)
   ctx.translate(x-cx+dx*peel+35*turn*f,py-cy)
   ctx.rotate(turn*tilt)
   ctx.scale(1,Math.cos(twist*tilt))
   ctx.translate(-x,-y)
   ctx.clip(path)
   const ratio=image.naturalWidth/field
   ctx.drawImage(image,(box[0]-cx+field/2)*ratio,(box[1]-cy+field/2)*ratio,box[2]*ratio,box[3]*ratio,...box)
   ctx.restore()
  }
 }
}
