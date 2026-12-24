import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {cx,cy,span,plates} from './wolf-plates'

// Build a single draw call with a local pivot and release time for each plate.
function geometry(){
 const parts=plates.map(({depth,points,x,y,release,turn,twist,dx,dy},index)=>{
  const shape=new T.Shape(points.map(([u,v])=>new T.Vector2(u-cx,cy-v)))
  const g=new T.ExtrudeGeometry(shape,{depth:14,bevelThickness:1.65,bevelSize:.88,bevelSegments:3,steps:1})
  const a=g.attributes.position
  const pivots=[],motion=[],face=[]
  // Mirror the cut of each left/right pair. Their release times stay independent.
  const direction=x<cx?-1:1, phase=Math.floor(index/2)*2.399963
  const radius=Math.max(...points.map(([u,v])=>Math.hypot(u-x,v-y)))
  const slopeX=direction*(.13*Math.cos(phase)-.105)
  const slopeY=.14*Math.sin(phase)
  for(let i=0;i<a.count;i++){
   const u=a.getX(i)+cx,v=cy-a.getY(i)
   a.setZ(i,depth+a.getZ(i)-14+slopeX*(u-x)+slopeY*(v-y))
   g.attributes.uv.setXY(i,u/1322,1-v/873)
   pivots.push(x-cx,cy-y,depth,release)
   motion.push(dx,-dy,turn,twist)
   face.push((u-x)/radius,(y-v)/radius,Math.cos(phase),Math.sin(phase))
  }
  g.computeVertexNormals()
  g.setAttribute('pivot',new T.Float32BufferAttribute(pivots,4))
  g.setAttribute('motion',new T.Float32BufferAttribute(motion,4))
  g.setAttribute('faceParams',new T.Float32BufferAttribute(face,4))
  return g
 })
 const merged=mergeGeometries(parts)
 for(const g of parts)g.dispose()
 return merged
}
const vertexShader=`
attribute vec4 pivot,motion,faceParams;
uniform float split;
varying vec2 imageUV;
varying vec3 N;
varying float edge,front;
mat2 roll(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
void main(){
 float fall=max(0.,(split-pivot.w)/.5);
 float peel=smoothstep(0.,.37,split);
 float tilt=.28*peel+1.65*fall*fall;
 vec3 p=position-pivot.xyz,n=normal;
 front=smoothstep(.65,.962,abs(normal.z));
 // Slight convexity across each polished face, with a separate machined bevel.
 vec2 dome=faceParams.xy*vec2(.29,.38)+faceParams.zw*vec2(.06,.08);
 n.xy+=front*dome;
 mat2 R=roll(motion.w*tilt);
 p.yz=R*p.yz;n.yz=R*n.yz;
 R=roll(-motion.z*tilt);
 p.xy=R*p.xy;n.xy=R*n.xy;
 vec4 view=modelViewMatrix*vec4(p+pivot.xyz,1.);
 view.xy+=motion.xy*peel+vec2(35.*motion.z*fall,-485.*fall*fall);
 gl_Position=projectionMatrix*view;
 N=normalMatrix*n;
 imageUV=uv;
 edge=gl_Position.y;
}`
const fragmentShader=`
uniform sampler2D art;
uniform float sweep,heat,split;
varying vec2 imageUV;
varying vec3 N;
varying float edge,front;
float band(float x,float width){return 1.-smoothstep(0.,width,abs(x));}
void main(){
 vec3 n=normalize(N);
 vec3 texel=texture2D(art,imageUV).rgb;
 vec2 pos=imageUV*vec2(1322.,-873.)+vec2(-632.5,504.);
 vec3 r=reflect(vec3(0.,0.,-1.),n);
 float fresnel=1.-abs(n.z);
 float ink=smoothstep(.24,.84,texel.g);
 float frost=smoothstep(.34,.96,texel.r);
 // Two independent studio strips with a cobalt horizon reflected in the metal.
 float h=.81*r.y-.48*r.x+.21*sin(3.5*r.x+pos.y*.022)+.22*sweep;
 float v=.78*r.x+.28*r.z+.14*cos(r.y*4.+pos.x*.025)+.24*sweep;
 vec3 blue=vec3(.018,.24,.72),ice=vec3(.035,.84,1.),silver=vec3(.77,.90,1.);
 vec3 metal=vec3(.016,.055,.119)+blue*(.18+band(h+.45,.32)*.63);
 metal+=silver*(.83*band(h-.27,.4)+.82*band(h-.23,.072)+.84*band(h+.36,.098));
 metal+=ice*(band(h+.60,.18)*.83+band(v+.38,.095)*.69);
 metal*=1.-band(v-.18,.115)*.72;
 metal+=silver*(band(h-.62,.043)+band(v-.46,.054)*.71);
 // The supplied artwork determines the engraved shadows, ice and silver inlay.
 vec3 tint=mix(vec3(.16,.86,1.),vec3(1.),frost);
 vec3 c=metal*tint*(.17+.85*ink)+vec3(.009,.019,.04)+texel*texel*(.22+.13*frost);
 c+=blue*band(h+.11,.13)*ink*.59;
 c=mix(metal*.75+ice*(.14+.69*fresnel),c,front);
 c+=vec3(.35,.84,1.)*band(pos.x+.41*pos.y-sweep*197.,12.)*(.11+.38*heat);
 vec2 eye=vec2(abs(pos.x)-43.,pos.y+1.);
 eye.y+=.32*eye.x;
 float flare=band(length(eye*vec2(.05,.125)),1.);
 c+=ice*flare*(.81+.56*heat)+silver*flare*flare*.74;
 float opacity=mix(1.,smoothstep(-1.,-.74,edge),smoothstep(0.,.24,split))*(1.-smoothstep(.89,1.,split));
 gl_FragColor=vec4(clamp(c,0.,1.)*opacity,opacity);
}`
export function createCrest(canvas,image,{icon=false}={}){
 const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:false,powerPreference:'low-power'})
 const camera=new T.OrthographicCamera(-1,1,1,-1,.1,1800)
 camera.position.z=900
 // Keep the reference at its native resolution and use one linear-filtered level.
 const texture=new T.Texture(image)
 texture.generateMipmaps=false
 texture.minFilter=T.LinearFilter
 texture.needsUpdate=true
 const uniforms={art:{value:texture},split:{value:0},sweep:{value:0},heat:{value:0}}
 const mat=new T.ShaderMaterial({vertexShader,fragmentShader,uniforms})
 const mesh=new T.Mesh(geometry(),mat)
 const scene=new T.Scene()
 scene.add(mesh)
 const resize=()=>{
  const w=canvas.clientWidth,h=canvas.clientHeight
  if(!w||!h)return
  renderer.setPixelRatio(icon?1:Math.min(devicePixelRatio,1.65,1280/w))
  renderer.setSize(w,h,false)
  const field=icon?346:span
  camera.left=-field/2;camera.right=field/2
  camera.top=field*h/w/2;camera.bottom=-camera.top
  camera.updateProjectionMatrix()
 }
 const observer=new ResizeObserver(resize)
 observer.observe(canvas)
 resize()
 function draw(time,x,y,progress,heat,drag){
  uniforms.split.value=progress
  uniforms.heat.value=heat
  uniforms.sweep.value=.57*x+.095*Math.sin(time*.83)+.26*Math.sin(drag)
  mesh.rotation.set(.29*y,.48*x+drag,-.026*x)
  renderer.render(scene,camera)
 }
 draw.dispose=()=>{
  observer.disconnect();texture.dispose();mesh.geometry.dispose();mat.dispose();renderer.dispose()
 }
 return draw
}
