// Registration points on the original 1322 × 873 PNG. The same closed paths
// frame the image, locate the UVs and determine the individual tumbling parts.
export const cx=632.5,cy=369,span=482
const left = [
 [519,213],[584,262],[578,250],[cx,274]
]
const edge = [
 [519,213],[512,311],[521,326],[519,349],[490,379],[499,376],[487,394],
 [514,385],[498,415],[508,411],[499,429],[514,422],[575,494],[567,477],
 [603,523],[602,511],[cx,533]
]
const mirror=([x,y])=>[2*cx-x,y]
const other=points=>points.slice(0,-1).reverse().map(mirror)
export const outline=[...left,...other(left),...edge.map(mirror).slice(1),...edge.slice(1,-1).reverse()]
export const cssPath='polygon('+outline.map(([x,y])=>x/13.22+'% '+y/8.73+'%').join(',')+')'
const templates=[
 // Ear, inner ear and crown
 [8,519,213,584,262,597,287,582,309,561,276],
 [4,519,213,561,276,582,309,542,296,529,266],
 [2,519,213,529,266,542,296,557,313,519,349,521,326,512,311],
 [16,578,250,cx,274,cx,319,597,287,584,262],
 [24,597,287,cx,319,cx,365,610,338,582,309],
 // Temple and brows
 [12,542,296,582,309,610,338,557,313],
 [20,557,313,610,338,cx,365,cx,371,610,369,571,345],
 [15,557,313,571,345,610,369,574,358,553,341],
 [1,557,313,534,365,514,385,487,394,499,376,490,379,519,349],
 [9,557,313,553,341,574,358,581,379,534,365],
 // Eyes, cheeks, beard
 [21,574,358,610,369,617,378,581,379],
 [14,534,365,581,379,589,390,578,406,537,380],
 [11,534,365,537,380,578,406,549,397,498,415,514,385],
 [6,508,411,549,397,588,414,552,410,514,422,499,429],
 [3,514,422,552,410,567,477,575,494],
 [13,552,410,588,414,598,450,603,523,567,477],
 // Bridge, fangs, jaw
 [29,610,369,cx,371,cx,400,617,378],
 [25,581,379,617,378,599,395,589,390],
 [31,589,390,599,395,617,378,cx,400,cx,413,588,414,549,397,578,406],
 [37,588,414,cx,413,cx,449,598,450],
 [23,598,450,cx,449,cx,475,609,471],
 [18,598,450,609,471,cx,475,cx,503,613,496,602,511,603,523],
 [20,602,511,613,496,cx,503,cx,533]
]
export const plates=templates.flatMap(([depth,...v])=>{
 const points=[]
 for(let i=0;i<v.length;i+=2)points.push([v[i],v[i+1]])
 return [points,points.map(mirror)].map(points=>({depth,points}))
}).map(({depth,points},i)=>{
 const x=points.reduce((s,p)=>s+p[0],0)/points.length
 const y=points.reduce((s,p)=>s+p[1],0)/points.length
 const side=x<cx?-1:1
 const seed=i*2.399963
 const release=.15+.26*(530-y)/318+.14*(.5+.5*Math.sin(seed*2.1))
 return {points,depth,x,y,release,dx:side*(8+Math.abs(x-cx)*.19)+Math.sin(seed)*20,
  dy:Math.cos(seed)*15,turn:Math.sin(seed+.46),twist:Math.cos(seed)}
})
