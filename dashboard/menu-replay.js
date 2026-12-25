import { backdropMotifs as motifs } from './backdrop-motifs.js';

// Lightweight, independent demo opponents. No match data, server calls or arena strategy code.
const colors = ['', 'red', 'blue'];
const neighbors = (i, n, h = n) => {
  const x = i % n, y = Math.floor(i / n);
  return [x ? i - 1 : -1, x < n - 1 ? i + 1 : -1, y ? i - n : -1, y < h - 1 ? i + n : -1];
};

function outside(board, n, color, h = n) {
  const mask = new Uint8Array(board.length);
  const stack = [];
  const visit = i => {
    if (i < 0 || mask[i] || board[i] === color) return;
    mask[i] = 1;
    stack.push(i);
  };
  for (let i = 0; i < n; i++) {
    visit(i); visit(board.length - n + i);
  }
  for (let y=0;y<h;y++) {visit(y*n);visit(y*n+n-1);}
  while (stack.length) for (const i of neighbors(stack.pop(), n, h)) visit(i);
  return mask;
}

function simulate(board, n, index, color, h = n) {
  const next = board.slice();
  next[index] = color;
  for (let pass = 0; pass < 20; pass++) {
    let changed = false;
    for (const wall of [1, 2]) {
      const victim = 3 - wall;
      const open = outside(next, n, wall, h);
      for (let i = 0; i < next.length; i++) {
        if (next[i] !== victim && next[i] !== victim + 2) continue;
        const after = open[i] ? victim : victim + 2;
        if (after !== next[i]) { next[i] = after; changed = true; }
      }
    }
    if (!changed) break;
  }
  return next;
}

function count(board) {
  const score = [0, 0, 0];
  for (const v of board) if (v > 2) score[5 - v]++;
  return score;
}

function claim(board, n, color) {
  const open = outside(board, n, color);
  const mask = new Uint8Array(board.length);
  const queue = [];
  const visit = i => {
    if (i < 0 || mask[i] || open[i] || board[i] === color) return;
    mask[i] = 1;
    queue.push(i);
  };
  for (let i = 0; i < board.length; i++) if (board[i] === 5 - color) visit(i);
  for (let j = 0; j < queue.length; j++) for (const i of neighbors(queue[j], n)) visit(i);
  return mask;
}

// Hunter prefers closing rings around enemy stones. Builder prioritizes blocking
// threats and linking friendly groups but will still take a good capture.
const tactics = [
  { hunt: 2.7, defend: .72, connect: .46, noise: 2.5 },
  { hunt: 1.85, defend: 2.5, connect: .9, noise: 2.25 },
];

function localValue(board, n, index, color, profile, random, h = n) {
  const foe = 3 - color;
  const x = index % n, y = Math.floor(index / n);
  const rim = Math.min(x, y, n - 1 - x, h - 1 - y);
  let value = -Math.abs(rim - 1.7) * .16 + random() * profile.noise;
  for (const i of neighbors(index, n, h)) {
    if (i < 0) continue;
    if (board[i] === color) value += profile.connect;
    if (board[i] === foe) value += .42;
    const around = neighbors(i, n, h);
    if (around.includes(-1)) continue;
    if (board[i] === foe) {
      const own = around.filter(k => board[k] === color).length;
      const free = around.filter(k => board[k] === 0).length;
      if (own + free === 4) value += profile.hunt * [1.15, 2, 4.1, 8.5][own];
    }
    if (board[i] === color) {
      const rival = around.filter(k => board[k] === foe).length;
      const free = around.filter(k => board[k] === 0).length;
      if (rival >= 2 && rival + free === 4) value += profile.defend * (rival === 3 ? 5 : 1.7);
    }
  }
  for (const [dx,dy] of [[-1,-1],[1,-1],[-1,1],[1,1]]) {
    const xx = x+dx, yy = y+dy;
    if (xx >= 0 && xx < n && yy >= 0 && yy < h && board[yy*n+xx] === color) value += .6 * profile.connect;
  }
  return value;
}

// Mini-game opponents use independent styles and a small tactical reply beam.
// The cheap score visits every legal move; only promising replies need a flood fill.
const exhibitionProfiles = [
  { name: "hunter", hunt: 3.2, defend: 1.15, connect: .46, noise: 1.5, caution: .69, forks: 3.1, centre: .34 },
  { name: "shelter", hunt: 1.8, defend: 2.4, connect: .94, noise: 1.3, caution: 1.05, forks: 1.7, centre: .17 },
  { name: "fork", hunt: 2.4, defend: 1.65, connect: .56, noise: 1.65, caution: .86, forks: 7.5, centre: .12 },
  { name: "sweep", hunt: 2.2, defend: 1.38, connect: .77, noise: 1.7, caution: .91, forks: 3.3, centre: .10 },
];
const noNoise=()=>0;

function openingFor(n,lastOpening,random,style){
  const center=(n-1)/2;
  const openingStyle=style;
  const x0=2+Math.floor(random()*(n-4)), y0=2+Math.floor(random()*(n-4));
  let index=-1,value=-Infinity;
  for(let i=0;i<n*n;i++){
    if(lastOpening?.n===n&&lastOpening.index===i)continue;
    const x=i%n,y=Math.floor(i/n),rim=Math.min(x,y,n-1-x,n-1-y);
    if(!rim)continue;
    const bias=openingStyle===0?Math.abs(x-center)+Math.abs(y-center):
      openingStyle===1?Math.abs(rim-1)+Math.abs(x+y-2*center)*.25:
      openingStyle===2?Math.abs(rim-2)+Math.abs(x-y)*.3:Math.abs(x-x0)+Math.abs(y-y0);
    const score=random()*2.2-bias*.50;
    if(score>value){index=i;value=score;}
  }
  return index;
}

// A compact 3-sided cage threatens its last vacant gap. Count distinct gaps,
// not stones: two cages plugged by the same reply aren't a fork.
function cageGaps(board,n,color,lookup) {
  const gaps=new Map(), foe=3-color;
  for(let i=0;i<board.length;i++) if(board[i]===foe) {
    const around=lookup[i];
    if(around.length!==4)continue;
    let walls=0,gap=-1;
    for(const j of around) if(board[j]===color) walls++; else if(!board[j])gap=j;
    if(walls===3&&gap>=0) gaps.set(gap,(gaps.get(gap)??0)+1);
  }
  return gaps;
}

function shapeValue(board,n,i,color,profile,front,ply){
  const x=i%n, y=Math.floor(i/n), enemy=3-color;
  const radius=profile.name==='sweep'?3:2, contacts=[];
  let friendly=0, enemies=0, supports=0, bends=0;
  for(let dy=-radius;dy<=radius;dy++)for(let dx=-radius;dx<=radius;dx++){
    const r=Math.max(Math.abs(dx),Math.abs(dy));
    if(!r||x+dx<0||x+dx>=n||y+dy<0||y+dy>=n)continue;
    const v=board[i+dy*n+dx];
    if(v===color){
      friendly+=1/r;
      if(r===1){contacts.push([dx,dy]); if(dx&&dy)supports++;}
    }else if(v===enemy)enemies+=1/r;
  }
  for(let j=0;j<contacts.length;j++)for(let k=j+1;k<contacts.length;k++){
    const [a,b]=contacts[j], [c,d]=contacts[k];
    if(a*c+b*d<=0)bends++;
  }
  const distance=Math.abs(x-front.x)+Math.abs(y-front.y);
  const edge=Math.min(x,y,n-1-x,n-1-y);
  switch(profile.name){
    case 'hunter': return Math.min(5,enemies)*1.75 - distance*(ply<10?1.2:.26);
    case 'shelter': return bends*1.1 + Math.min(3,supports)*1.4 + (edge===1?2:0) - Math.max(0,friendly-4.5)*.8 - distance*.52;
    case 'fork': return Math.min(friendly,enemies)*1.35 + (bends?1.6:0) - Math.abs(distance-1.6)*.61;
    default: return Math.min(2.8,friendly)*.75 + Math.min(3.2,enemies)*1.42 - distance*(ply<10?1.65:1.05);
  }
}

function replyLoss(board,n,color,enemy,before,lookup) {
  const foe=3-color;
  const options=[];
  const fastThreats=cageGaps(board,n,foe,lookup);
  for(let i=0;i<board.length;i++) if(!board[i]) {
    const near=lookup[i];
    // Isolated moves cannot close a contour, unless diagonals supply its rim.
    let support=near.reduce((sum,j)=>sum+Number(board[j]===foe),0);
    if(support<2) {
      const x=i%n,y=Math.floor(i/n);
      for(const dy of [-1,1])for(const dx of [-1,1])
        if(x+dx>=0&&x+dx<n&&y+dy>=0&&y+dy<n&&board[i+dy*n+dx]===foe)support++;
    }
    if(support<2&&!fastThreats.has(i)) continue;
    const value=(fastThreats.get(i)??0)*24+localValue(board,n,i,foe,enemy,noNoise)+support*.38;
    options.push({i,value});
  }
  options.sort((a,b)=>b.value-a.value);
  let worst=0;
  for(const {i} of options.slice(0,5)) {
    const delta=count(simulate(board,n,i,foe));
    worst=Math.max(worst,(delta[foe]-before[foe])*35-(delta[color]-before[color])*24);
  }
  return worst;
}

function choose(board,n,color,profile,enemy,random,lookup,ply,front) {
  const foe=3-color,before=count(board),options=[];
  // The trailing style seeks nearby chances rather than quietly filling the rim.
  const deficit=Math.min(3,Math.max(0,before[foe]-before[color]));
  const attack={...profile,defend:profile.defend*(ply<10?.47:.66),hunt:profile.hunt*(1+deficit*.8)};
  for(let i=0;i<board.length;i++) if(!board[i]){
    const position=simulate(board,n,i,color),after=count(position);
    const tactical=(after[color]-before[color])*36-(after[foe]-before[foe])*44;
    const x=i%n,y=Math.floor(i/n), distance=Math.abs(x-(n-1)/2)+Math.abs(y-(n-1)/2);
    const value=tactical+localValue(board,n,i,color,attack,random)-distance*profile.centre*.24
      +shapeValue(board,n,i,color,profile,front,ply);
    options.push({index:i,position,after,value});
  }
  options.sort((a,b)=>b.value-a.value);
  if(ply<5||options.length<2)return options[0];
  // Reward positions that can turn two partial cages into separate threats.
  // Distinct empty gates are useful even when a direct attack gets parried.
  const staging = position => {
    const doors=new Map();
    for(let i=0;i<position.length;i++)if(position[i]===foe&&lookup[i].length===4){
      const around=lookup[i], remaining=around.filter(j=>!position[j]);
      if(remaining.length!==2||!around.every(j=>!position[j]||position[j]===color))continue;
      for(const j of remaining)doors.set(j,(doors.get(j)??0)+1);
    }
    const multi=[...doors.values()].filter(v=>v>1).length;
    return Math.min(7,doors.size)*(profile.name==="shelter"?.82:1.25)+Math.min(3,multi)*(profile.name==="fork"?6:3.2);
  };
  let best=options[0],bestScore=-Infinity;
  const width=ply===5?9:6;
  for(const option of options.slice(0,width)) {
    const threats=cageGaps(option.position,n,color,lookup);
    const forks=Math.max(0,threats.size-1);
    const loss=replyLoss(option.position,n,color,enemy,option.after,lookup);
    const value=option.value+profile.forks*forks+Math.min(3,threats.size)*.55+staging(option.position)-loss*profile.caution*.41;
    if(value>bestScore){best=option;bestScore=value;}
  }
  return best;
}

function exhibitionSize(random, lastOpening) {
  const sizes = [7, 8, 9].filter(n => n !== lastOpening?.n);
  return sizes[Math.floor(random() * sizes.length)];
}

export function createExhibition({ random = Math.random, size, lastOpening } = {}) {
  const n = size ?? exhibitionSize(random, lastOpening);
  const profileCount=exhibitionProfiles.length;
  const first=(Math.floor(random()*(profileCount-(lastOpening?.first!=null?1:0)))+(lastOpening?.first!=null?lastOpening.first+1:0))%profileCount;
  const second=(first+1+Math.floor(random()*(exhibitionProfiles.length-1)))%exhibitionProfiles.length;
  const profiles=[first,second].map(i=>{
    const p=exhibitionProfiles[i];
    return {...p,hunt:p.hunt*(.82+random()*.36),defend:p.defend*(.8+random()*.4),caution:p.caution*(.89+random()*.22)};
  });
  const lookup=Array.from({length:n*n},(_,i)=>neighbors(i,n).filter(j=>j>=0));
  const side=random()<.5?-1:1, vertical=random()<.5;
  const layout=Math.floor(random()*3), centre=(n-1)/2;
  const style=(first+layout)%4;
  let board = new Uint8Array(n * n), ply = 0, opening;
  function frontAt(ply,color) {
    const first={x:opening.index%n,y:Math.floor(opening.index/n)};
    const shift=layout===0?(ply<12?1.5:-1.5):layout===1?(ply<16?-.5:2):0;
    const depth=layout===2?(ply<16?0:1.75):shift;
    const anchor=profiles[color-1].name==="sweep"?1.5:0;
    const origin=axis=>Math.max(1,Math.min(n-2,first[axis]*.67+centre*.33));
    const scale=colour=>colour===1?-.9:.9;
    return { x:origin("x")+side*(vertical?depth+anchor:scale(color)),
      y:origin("y")+side*(vertical?scale(color):depth+anchor) };
  }
  return {
    n,
    styles: profiles.map(p=>p.name),
    get opening() { return opening; },
    step() {
      if (ply === board.length) return null;
      const color = 1 + (ply % 2);
      const firstMove=ply===0?openingFor(n,lastOpening,random,style):-1;
      const { index, position } = firstMove<0
        ? choose(board,n,color,profiles[color-1],profiles[2-color],random,lookup,ply,frontAt(ply,color))
        : {index:firstMove,position:simulate(board,n,firstMove,color)};
      if (ply === 0) opening = { n, index, first };
      const captured = [0, 0, 0];
      let revived = 0;
      for (let i = 0; i < position.length; i++) {
        if (position[i] >= 3 && board[i] !== position[i]) captured[5 - position[i]]++;
        if (board[i] >= 3 && position[i] < 3) revived++;
      }
      board = position;
      ply++;
      return {
        index, color: colors[color], board, ply, ended: ply === board.length, captured, revived,
        score: count(board),
        masks: [null, claim(board,n,1), claim(board,n,2)],
      };
    },
  };
}


// Each outline is a group of grid walks. Its edges are only rendered after
// both endpoints have actually been played and are still alive.
export function planBackdropMotif(board,width,height,color,random,reserved,design,placement) {
  const anchors=placement?.anchors??(color===1?[.12,.15,.19,.25,.34]:[.88,.85,.81,.75,.66]).flatMap(x=>
    [.21,.78,.12,.89,.52,.35,.66].map(y=>[Math.round(x*(width-1)),Math.round(y*(height-1))]));
  const bias=placement?0:Math.floor(random()*anchors.length);
  for(let t=0;t<motifs.length;t++) for(let i=0;i<anchors.length;i++) {
    const motifIndex=(design+t*(placement?.stride??1))%motifs.length;
    const motif=motifs[motifIndex], [anchorX,anchorY]=anchors[(i+bias)%anchors.length];
    if(placement?.names?.has(motif.name))continue;
    const { left, right, top, bottom }=motif.bounds;
    const cx=Math.max(-left,Math.min(width-1-right,anchorX));
    const cy=Math.max(-top,Math.min(height-1-bottom,anchorY));
    const box=[cx+left,cy+top,cx+right,cy+bottom];
    if (placement && !placement.fits(box)) continue;
    const cells=new Set(), links=new Set();
    let valid=true;
    const point=(x,y)=>{
      const px=cx+x, py=cy+y;
      if(px<0||px>=width||py<0||py>=height) {valid=false;return -1;}
      const n=py*width+px;
      if(board[n]||reserved.has(n)) {valid=false;return -1;}
      cells.add(n);return n;
    };
    for(const walk of motif.walks) {
      let prior=point(...walk[0]);
      for(let j=1;j<walk.length&&valid;j++){
        const [ax,ay]=walk[j-1], [bx,by]=walk[j];
        const steps=Math.max(Math.abs(bx-ax),Math.abs(by-ay));
        for(let k=1;k<=steps&&valid;k++){
          const next=point(Math.round(ax+(bx-ax)*k/steps),Math.round(ay+(by-ay)*k/steps));
          if(valid&&prior!==next)links.add(Math.min(prior,next)*board.length+Math.max(prior,next));
          prior=next;
        }
      }
      if(!valid)break;
    }
    if(valid)return {name:motif.name,motifIndex,box,zone:anchors[(i+bias)%anchors.length][2],cells:[...cells],links:[...links].map(key=>[Math.floor(key/board.length),key%board.length])};
  }
  return {name:'',cells:[],links:[]};
}

const backdropOpening = 12;
export const backdropGallerySize = (w,h) => Math.min(13,7+Math.ceil(Math.max(0,w*h-3400)/410));
const backdropMinWidth = 46, backdropMinHeight = 42;
const backdropMaxWidth = 100, backdropMaxHeight = 70;
export const backdropDotLimit = (w,h) => w*h<=3400
  ? Math.min(110,Math.max(68,Math.round(w*h*.043)))
  : Math.min(240,Math.round(w*h*.046));
const backdropMatchLimit = (w,h) => w*h<=3400 ? 3 : w*h<5000 ? 5 : 6;
const backdropWarmLimit = (w,h) => w*h<=3400 ? 720 : 1350;
const backdropPosterStorage = 'dots-backdrop-poster-v2';
const backdropFadeIn = 860;
const backdropDotFade = 2800;
const backdropFigureFade = 6400;
const backdropMatchFade = 3800;
const backdropNeighborSteps = [[1,0],[-1,1],[0,1],[1,1]];
const backdropMoveInterval = 480;
const backdropRetireMoves = duration => Math.ceil(duration/backdropMoveInterval)+1;
const matchBox=({x,y,n=7})=>[x-(n-1)/2,y-(n-1)/2,x+(n-1)/2,y+(n-1)/2];
export const boxesOverlap=([l,t,r,b],[x,y,xx,yy],gap=0)=>l<=xx+gap&&r+gap>=x&&t<=yy+gap&&b+gap>=y;

// Anchor each cluster near its old relative position; all colored stones
// share the same screen-space square lattice, even on a portrait viewport.
export function backdropLattice(width,height,w,h) {
  const cw=w/width,ch=h/height,step=Math.min(cw,ch);
  const xSlots=Math.floor(w/step+.000001), ySlots=Math.floor(h/step+.000001);
  const x0=(w-(xSlots-1)*step)/2,y0=(h-(ySlots-1)*step)/2;
  const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
  function place([l,t,r,b]) {
    const x=clamp(Math.round(((l+r+1)*cw/2-x0)/step-(r-l)/2),0,xSlots-1-r+l);
    const y=clamp(Math.round(((t+b+1)*ch/2-y0)/step-(b-t)/2),0,ySlots-1-b+t);
    return {box:[x,y,x+r-l,y+b-t],point:(xx,yy)=>project(x+xx-l,y+yy-t)};
  }
  const project=(x,y)=>[Math.round((x0+x*step)*10)/10,Math.round((y0+y*step)*10)/10];
  const scatter=(x,y)=>place([x,y,x,y]);
  return {place,scatter,project,columns:xSlots,rows:ySlots,step,origin:[x0,y0],offset:[x0-step/2,y0-step/2]};
}

// A little neutral scatter fills only genuine gaps on the projected screen lattice.
// The logical board stays legal and unchanged, including saved games. We reserve
// the artwork and match footprints, and never put a decoration over a live dot.
export function backdropCoverage(width,height,points=[],reserved=[],previous=[]) {
  const area=width*height;
  if(!Number.isSafeInteger(area)||width<1||height<1||area>100000)return [];
  const radius=Math.max(6,Math.ceil(Math.sqrt(area/110)/1.35));
  const budget=Math.min(120,Math.max(8,Math.ceil(area/(radius*radius*.65))));
  const covered=new Uint8Array(area), blocked=new Uint8Array(area), near=new Uint8Array(area);
  const stamp=(mask,x,y,r)=>{
    for(let yy=Math.max(0,y-r);yy<=Math.min(height-1,y+r);yy++)
      mask.fill(1,yy*width+Math.max(0,x-r),yy*width+Math.min(width-1,x+r)+1);
  };
  const valid=(x,y)=>Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&x<width&&y>=0&&y<height;
  for(const [x,y] of points)if(valid(x,y)) {
    stamp(covered,x,y,radius);stamp(near,x,y,2);stamp(blocked,x,y,1);
  }
  for(const [l,t,r,b] of reserved) {
    for(let y=Math.max(0,t-1);y<=Math.min(height-1,b+1);y++)
      blocked.fill(1,y*width+Math.max(0,l-1),y*width+Math.min(width-1,r+1)+1);
  }
  const hash=(x,y)=>(Math.imul(x+17,73856093)^Math.imul(y+31,19349663))>>>0;
  const result=[];
  const add=(x,y,color=1+(hash(x,y)>>>7)%2)=>{
    if(!valid(x,y)||blocked[y*width+x]||result.length>=budget)return false;
    result.push([x,y,color]);stamp(covered,x,y,radius);stamp(blocked,x,y,2);return true;
  };
  // Hold existing markers until real activity reaches them, rather than
  // choosing a completely new arrangement on every animated move.
  for(const [x,y,color] of previous) if(valid(x,y)&&!near[y*width+x])add(x,y,color);
  const span=radius+1;
  for(let top=0;top<height;top+=span)for(let left=0;left<width;left+=span) {
    const right=Math.min(width,left+span),bottom=Math.min(height,top+span);
    const jitter=hash(left,top), ax=left+jitter%(right-left), ay=top+(jitter>>>11)%(bottom-top);
    let best=-1,bestScore=Infinity;
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++) {
      const i=y*width+x;
      if(covered[i]||blocked[i])continue;
      const score=(x-ax)**2+(y-ay)**2;
      if(score<bestScore){best=i;bestScore=score;}
    }
    if(best>=0)add(best%width,Math.floor(best/width));
  }
  // Fill leftover narrow strips and corners too, not only complete tiles.
  for(let i=0;i<area&&result.length<budget;i++)if(!covered[i]&&!blocked[i])add(i%width,Math.floor(i/width));
  return result;
}

export function createBackdropGame({ width, height, random = Math.random, checkpoint }) {
  // Keep the legacy slot history readable by tabs running an older bundle.
  const used=checkpoint?.used?.slice()??Array(10).fill(-1);
  const available=checkpoint?.available.slice()??[0,5,17];
  const dotLimit=backdropDotLimit(width,height), gallerySize=backdropGallerySize(width,height), matchLimit=backdropMatchLimit(width,height);
  const pockets=[[.12,.33],[.88,.67],[.13,.68],[.87,.32],[.36,.34],[.64,.67],[.65,.33],[.35,.67],[.25,.48],[.75,.52]];
  const matches=(checkpoint?.matches??[]).map(m=>({...m,board:Uint8Array.from(m.board),fadeAt:m.fadeAt??Infinity}));
  let nextMatchAt=checkpoint?.nextMatchAt??24, lastMatchPocket=checkpoint?.lastMatchPocket??-1;
  const unitAt=checkpoint?.unitAt?Uint32Array.from(checkpoint.unitAt):new Uint32Array(width*height);
  const units=new Map(checkpoint?.units.map(unit=>[unit.id,{...unit,fadeAt:unit.fadeAt??Infinity}]));
  const jobs=checkpoint?.jobIds.map(id=>units.get(id)??null)??[null,null,null];
  let board=checkpoint?.board?Uint8Array.from(checkpoint.board):new Uint8Array(width*height);
  // Sparse triples replace whole-grid copies on every background move. Read
  // the previous layout as well so a deploy doesn't wipe an existing scene.
  const stones=checkpoint?.stones;
  if(stones) for(let j=0;j<stones.length;j+=3) {
    const i=stones[j];
    board[i]=stones[j+1];unitAt[i]=stones[j+2];
  }
  let ply=checkpoint?.ply??0, serial=checkpoint?.serial??0;
  const savedDesign=checkpoint?.design, savedStride=checkpoint?.motifStride;
  let design=Number.isSafeInteger(savedDesign)&&savedDesign>=0?savedDesign%motifs.length:Math.floor(random()*motifs.length);
  const gcd=(a,b)=>b?gcd(b,a%b):a;
  let motifStride=Number.isSafeInteger(savedStride)&&savedStride>0&&savedStride<motifs.length?savedStride:7+design%13;
  while(gcd(motifStride,motifs.length)!==1)motifStride++;
  const activeShapes=()=>[...units.values()].filter(unit=>unit.name);
  const localSpace=(x,y,radius=5)=>{
    let density=0,nearest=radius+1;
    for(let yy=Math.max(0,y-radius);yy<=Math.min(height-1,y+radius);yy++)
      for(let xx=Math.max(0,x-radius);xx<=Math.min(width-1,x+radius);xx++)
        if(board[yy*width+xx]){density++;nearest=Math.min(nearest,Math.max(Math.abs(xx-x),Math.abs(yy-y)));}
    return {density,nearest};
  };
  const insideBox=(x,y,[l,t,r,b],pad=0)=>x>=l-pad&&x<=r+pad&&y>=t-pad&&y<=b+pad;
  const create=(unit)=>{unit.id=++serial;units.set(unit.id,unit);return unit;};
  const complete=unit=>unit.cursor===unit.cells.length;
  // Upgrading from the age-based policy must not blank an existing drawing.
  if(checkpoint && checkpoint.gallery!==1) for(const unit of units.values()) {
    if(ply<unit.fadeAt)unit.fadeAt=Infinity;
  }
  function plan(color, shapes) {
    // Sample the whole lattice instead of snapping to ten persistent slots.
    // Prefer open space around the card, but keep the middle in the draw.
    const phaseX=random(), phaseY=random(), visited=new Set(), anchors=[];
    const last=shapes.at(-1)?.box;
    for(let i=0;i<104;i++){
      // Independent candidates make layouts less regular; a low-discrepancy
      // fallback still guarantees broad coverage for deterministic seeds.
      const u=i<70?random():(phaseX+i*.7548776662)%1, v=i<70?random():(phaseY+i*.5698402910)%1;
      const x=Math.floor(u*width), y=Math.floor(v*height), index=y*width+x;
      if(visited.has(index))continue;
      visited.add(index);
      const edge=Math.max(Math.abs(u-.5),Math.abs(v-.5));
      const distance=last?Math.hypot(u-(last[0]+last[2]+1)/(2*width),v-(last[1]+last[3]+1)/(2*height)):.5;
      const sector=(Math.floor((Math.atan2(v-.5,u-.5)+Math.PI)*4/Math.PI)+8)%8;
      const space=localSpace(x,y,6);
      anchors.push([x,y,sector,random()*1.15+edge*.12+Math.min(distance,.4)*.42
        +space.nearest*.18-Math.min(space.density,30)*.055]);
    }
    anchors.sort((a,b)=>b[3]-a[3]);
    const fits=box=>!shapes.some(s=>boxesOverlap(box,s.box,1))&&!matches.some(m=>boxesOverlap(box,matchBox(m),1));
    const names=new Set(shapes.map(s=>s.name));
    const draft=planBackdropMotif(board,width,height,color,random,new Set(),design,{anchors,fits,names,stride:motifStride});
    if (!draft.cells.length) return null;
    design=(draft.motifIndex+motifStride)%motifs.length;
    return create({...draft,color,cursor:0,fadeAt:Infinity});
  }
  function tickMatches() {
    for(let i=matches.length-1;i>=0;i--) if(ply>=matches[i].fadeAt+backdropRetireMoves(backdropMatchFade)) matches.splice(i,1);
    const opaque=matches.filter(m=>m.fadeAt===Infinity);
    const active=opaque.filter(m=>!m.doneAt);
    const footprint=(cx,cy)=>{
      let crowded=0;
      for(let y=cy-3;y<=cy+3;y++)for(let x=cx-3;x<=cx+3;x++){
        if(x<0||x>=width||y<0||y>=height)continue;
        if(board[y*width+x])crowded+=units.get(unitAt[y*width+x])?.name?3:1;
      }
      return crowded;
    };
    if(ply>=nextMatchAt&&matches.length<matchLimit&&active.length<matchLimit-1) {
      const phaseX=random(), phaseY=random();
      const anchors=Array.from({length:36},(_,id)=>[(phaseX+id*.7548776662)%1,(phaseY+id*.5698402910)%1]);
      const site=[...anchors,...pockets].map(([x,y],id)=>({id,x:3+Math.round(x*(width-7)),y:3+Math.round(y*(height-7))}))
        .filter(p=>!matches.some(m=>boxesOverlap(matchBox(p),matchBox(m),1))&&
          !activeShapes().some(shape=>boxesOverlap(matchBox(p),shape.box,1)))
        .map(p=>({...p,density:footprint(p.x,p.y),rank:random()*12+(p.id===lastMatchPocket?3:0)-localSpace(p.x,p.y,6).nearest*.8}))
        .sort((a,b)=>(a.density+a.rank)-(b.density+b.rank))[0];
      if(site){
        matches.push({id:++serial,x:site.x,y:site.y,n:7,board:new Uint8Array(49),moves:0,
          last:ply-1,spin:Number(random()>.5),fadeAt:Infinity,doneAt:0,finishAfter:27+Math.floor(random()*12),score:[0,0,0]});
        lastMatchPocket=site.id;
      }
      nextMatchAt=ply+(site?(matchLimit>3?7:12)+Math.floor(random()*14):7);
    }
    const game=active.reduce((a,m)=>!a||m.last<a.last?m:a,null);
    if(game&&(matchLimit>3||ply%2===0)) {
      const n=game.n,color=game.moves%2+1, previous=game.board;
      const profile=tactics[(color-1)^game.spin], afters=[];
      const candidates=[];
      for(let i=0;i<previous.length;i++) if(!previous[i]) candidates.push([i,localValue(previous,n,i,color,profile,random)]);
      candidates.sort((a,b)=>b[1]-a[1]);
      for(const [i,rank] of candidates.slice(0,9)) {
        const next=simulate(previous,n,i,color), score=count(next), foe=3-color;
        afters.push({next,score,rank:rank+28*(score[color]-game.score[color])-32*(score[foe]-game.score[foe])});
      }
      const chosen=afters.reduce((a,b)=>!a||b.rank>a.rank?b:a,null);
      if(chosen){game.board=chosen.next;game.score=chosen.score;game.moves++;game.last=ply;}
      if(!chosen||game.moves>=game.finishAfter&&(game.score[1]+game.score[2]>0||game.moves>=46))game.doneAt=ply;
    }
    const oldest=opaque.find(m=>m.doneAt);
    if(oldest&&(ply-oldest.doneAt>=25 || ply-oldest.doneAt>=8&&(opaque.length>=matchLimit||footprint(oldest.x,oldest.y)>25)))oldest.fadeAt=ply;
  }
  function frame(index=-1,color=1+(ply+1)%2,captured=0,formation="") {
    const fading=(fadeAt,duration)=>ply>=fadeAt?Math.min(duration,(ply-fadeAt)*backdropMoveInterval):null;
    return {width,height,index,color,board,ply,unitAt,captured,formation,
      scattered:[...units.values()].filter(unit=>!unit.name).length,
      matches:matches.map(({id,x,y,n,board,moves,score,fadeAt})=>({id,x,y,n,board,moves,score,retireMs:fading(fadeAt,backdropMatchFade)})),
      figures:activeShapes().map(({id,name,color,zone,box,links,cursor,cells,fadeAt})=>({id,name,color,zone,box,links,complete:cursor===cells.length,fading:ply>=fadeAt,retireMs:fading(fadeAt,backdropFigureFade)})),
      fadingDots:[...units.values()].filter(unit=>!unit.name&&ply>=unit.fadeAt).map(({id,fadeAt})=>({id,retireMs:fading(fadeAt,backdropDotFade)})),
    };
  }
  return {
    frame,
    checkpoint:()=>{
      const stones=[];
      for(let i=0;i<board.length;i++) if(board[i]) stones.push(i,board[i],unitAt[i]);
      return {gallery:1,width,height,ply,serial,design,motifStride,used:[...used],available:[...available],stones,nextMatchAt,lastMatchPocket,
        matches:matches.map(m=>({...m,board:[...m.board],fadeAt:Number.isFinite(m.fadeAt)?m.fadeAt:null})),
        jobIds:jobs.map(job=>job?.id??0),
        units:[...units.values()].map(unit=>({...unit,fadeAt:Number.isFinite(unit.fadeAt)?unit.fadeAt:null})),
      };
    },
    step() {
      ply++;
      // Retire only the artwork that has already dissolved. Existing stones
      // keep their positions and the miniature/real matches use a different model.
      let trimmed=false;
      for (const [id,unit] of units) if (ply>=unit.fadeAt+backdropRetireMoves(unit.name?backdropFigureFade:backdropDotFade)) {
        if (!trimmed) {board=board.slice();trimmed=true;}
        for (const index of unit.cells) {board[index]=0;unitAt[index]=0;}
        units.delete(id);
      }
      const color=1+(ply+1)%2, shapes=activeShapes();
      if (!jobs[color] && ply>=available[color] && shapes.length<gallerySize+3) {
        const draft=plan(color,shapes);
        if(draft) {jobs[color]=draft;shapes.push(draft);}
        else available[color]=ply+8;
      }
      // Leave space for the outlines and allow ordinary play between strokes.
      const job=jobs[color];
      const intended=job && (!job.cursor || ply%8!==(color===1?1:4)) ? job.cells[job.cursor] : undefined;
      let candidates;
      if(intended!==undefined) candidates=[{index:intended,value:0}];
      else {
        const blocked=i=>{
          if(board[i])return true;
          const x=i%width,y=Math.floor(i/width);
          return shapes.some(s=>insideBox(x,y,s.box,1))||matches.some(m=>insideBox(x,y,matchBox(m),1));
        };
        const quadrant=i=>(i%width>=width/2?1:0)+(Math.floor(i/width)>=height/2?2:0);
        const scatter=[0,0,0,0];
        for(const unit of units.values())if(!unit.name&&unit.fadeAt===Infinity)scatter[quadrant(unit.cells[0])]++;
        const q=scatter.reduce((a,n,i)=>n<scatter[a]?i:a,Math.floor(random()*4));
        const fx=q%2?.73:.27, fy=q>=2?.74:.26;
        const indices=new Set();
        for(let j=0;j<20;j++) {
          const x=Math.floor(fx*width+(random()-.5)*width*.36), y=Math.floor(fy*height+(random()-.5)*height*.33);
          const i=y*width+x;
          if(x>=0&&x<width&&y>=0&&y<height&&!blocked(i)) indices.add(i);
          const anywhere=Math.floor(random()*board.length);
          if(!blocked(anywhere)) indices.add(anywhere);
        }
        if(!indices.size) {
          const i=board.findIndex((value,i)=>!blocked(i));
          // If the decorative outlines temporarily occupy every suitable
          // pocket, advance their clocks without drawing over a reservation.
          if(i>=0) indices.add(i);
        }
        candidates=[...indices].map(index=>{
          const space=localSpace(index%width,Math.floor(index/width));
          return {index,value:localValue(board,width,index,color,tactics[color-1],random,height)-scatter[quadrant(index)]*.38
            +space.nearest*.94-Math.min(space.density,18)*.14};
        })
          .sort((a,b)=>b.value-a.value).slice(0,3);
      }
      const before=count(board);
      let index=-1, next=board, best=-Infinity, score=before;
      for(const candidate of candidates) {
        const result=simulate(board,width,candidate.index,color,height), after=count(result), foe=3-color;
        const value=candidate.value+20*(after[color]-before[color])-25*(after[foe]-before[foe]);
        if(value>best) {index=candidate.index;next=result;best=value;score=after;}
      }
      if(index>=0) {
        if(intended!==undefined) {
          unitAt[index]=job.id;
          if(++job.cursor===job.cells.length) {
            available[color]=ply+4+Math.floor(random()*9);
            jobs[color]=null;
          }
        } else {
          const dot=create({cells:[index],fadeAt:Infinity});
          unitAt[index]=dot.id;
        }
      }
      // Choose the oldest still-opaque member of each independent queue.
      // A replacement is already finished before any of the gallery can fade.
      const finished=shapes.filter(s=>complete(s)&&s.fadeAt===Infinity);
      if(finished.length>gallerySize && !shapes.some(s=>s.fadeAt!==Infinity)) {
        const earliest=shapes.find(s=>s.fadeAt===Infinity);
        if(earliest && complete(earliest))earliest.fadeAt=ply;
      }
      if(finished.length>=gallerySize) {
        const dots=[...units.values()].filter(u=>!u.name&&u.fadeAt===Infinity);
        // Stagger a migrated backlog instead of fading many dots at once.
        if(dots.length>dotLimit && (ply%2===0 || dots.length>dotLimit+8))dots[0].fadeAt=ply;
      }
      board=next;
      tickMatches();
      return frame(index,color,Math.max(0,score[color]-before[color]),intended===undefined?"":job.name);
    },
  };
}

const readyGallery=frame=>frame.matches.filter(m=>m.moves>0).length>=(backdropMatchLimit(frame.width,frame.height)>3?3:1) && frame.figures.filter(f=>f.complete&&!f.fading).length>=backdropGallerySize(frame.width,frame.height) &&
  frame.scattered>=backdropDotLimit(frame.width,frame.height)-6;

export function primeBackdrop(game, count) {
  let frame=game.frame();
  count??=backdropWarmLimit(frame.width,frame.height);
  for(let i=0;i<count;i++) {
    if(readyGallery(frame))break;
    frame=game.step();
  }
  return frame;
}

// Translate a pre-gallery save to the wider grid once, without discarding its points.
function upgradeBackdrop(s) {
  if(s.width>=backdropMinWidth && s.height>=backdropMinHeight)return s;
  const width=Math.max(s.width,backdropMinWidth),height=Math.max(s.height,backdropMinHeight);
  const x=i=>Math.round(i*(width-1)/(s.width-1)), y=i=>Math.round(i*(height-1)/(s.height-1));
  const move=i=>y(Math.floor(i/s.width))*width+x(i%s.width);
  const stones=[];
  if(s.stones) for(let j=0;j<s.stones.length;j+=3)stones.push(move(s.stones[j]),s.stones[j+1],s.stones[j+2]);
  else for(let j=0;j<s.board.length;j++) if(s.board[j])stones.push(move(j),s.board[j],s.unitAt[j]);
  const units=s.units.map(u=>({ ...u,cells:u.cells.map(move),links:u.links?.map(([a,b])=>[move(a),move(b)]),
    box:u.box?[x(u.box[0]),y(u.box[1]),x(u.box[2]),y(u.box[3])]:undefined }));
  return {...s,width,height,stones,units,board:undefined,unitAt:undefined};
}

// Trace the captured cells at the actual wall stones, not square tiles around the victims.
export function territoryPaths(mask, position, color, n, point) {
  let fill = '', outline = '';
  const edge = (a,b) => {
    const wall = mask[a] ? b : a;
    if (position[wall] === color) return point(wall);
    const p = point(a), q = point(b);
    return [(p[0]+q[0])/2, (p[1]+q[1])/2];
  };
  const pair = p => p.join(' ');
  const polygon = points => 'M' + points.map(pair).join('L') + 'Z';
  const segment = (a,b) => 'M' + pair(a) + 'L' + pair(b);
  for (let y = 0; y < n-1; y++) for (let x = 0; x < n-1; x++) {
    const i = y*n+x;
    const corners = [i,i+1,i+n+1,i+n];
    const inside = corners.map(j => mask[j]);
    if (!inside.some(Boolean)) continue;
    const separate = inside[0] === inside[2] && inside[1] === inside[3] && inside[0] !== inside[1];
    if (separate) {
      for (let j = 0; j < 4; j++) if (inside[j]) {
        const a = edge(corners[(j+3)%4],corners[j]), b = edge(corners[j],corners[(j+1)%4]);
        fill += polygon([a,point(corners[j]),b]);
        outline += segment(a,b);
      }
      continue;
    }
    const points = [], cuts = [];
    for (let j = 0; j < 4; j++) {
      const k = (j+1)%4;
      if (inside[j]) points.push(point(corners[j]));
      if (inside[j] !== inside[k]) {
        const p = edge(corners[j],corners[k]);
        points.push(p); cuts.push(p);
      }
    }
    fill += polygon(points);
    if (cuts.length === 2) outline += segment(...cuts);
  }
  return { fill, outline };
}

function mountBackdrop(host) {
  const ns = 'http://www.w3.org/2000/svg';
  const create = (tag, cls) => {
    const node = document.createElementNS(ns,tag);
    node.setAttribute('class',cls);
    return node;
  };
  const display = create('svg','ambient-board');
  display.setAttribute('focusable','false');
  display.style.setProperty('--ambient-fade-in',backdropFadeIn+'ms');
  const captures=create('g','ambient-captures'), scene=create('g','ambient-scene');
  display.append(captures,scene);
  const layers=new Map(), matchGeometry=new Map();
  function layer(key,color,retireMs,figure,match) {
    if(!layers.has(key)) {
      const group=create('g','ambient-team ambient-'+colors[color]);
      const links=create('path','ambient-links'), stones=create('path','ambient-stones'), dead=create('path','ambient-dead');
      const territory=create('path','ambient-match-claim'),rim=create('path','ambient-match-outline');
      let claimGroup;
      if(match) {
        group.dataset.ambientMatch=match.id;
        claimGroup=create('g','ambient-team ambient-'+colors[color]);
        claimGroup.dataset.ambientClaim=match.id;
        claimGroup.append(territory,rim);captures.append(claimGroup);
      }
      group.append(links,stones,dead);
      scene.append(group);
      layers.set(key,{group,links,stones,dead,territory,rim,claimGroup});
    }
    const node=layers.get(key);
    if (retireMs!=null&&!node.group.hasAttribute('data-fading')) {
      for(const group of [node.group,node.claimGroup]) if(group){
        group.style.setProperty('--retire-offset',-retireMs+'ms');
        group.style.setProperty('--retire-duration',(match?backdropMatchFade:figure?backdropFigureFade:backdropDotFade)+'ms');
        group.setAttribute('data-fading','');
      }
    }
    if(figure) node.group.dataset.figure=figure.name;
    else if(!match&&retireMs!=null) node.group.dataset.fadingDot='';
    return node;
  }
  const drops = create('g','ambient-pulses');
  display.append(drops);
  host.append(display);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const contrast = matchMedia('(forced-colors: active)');
  const storageKey='dots-backdrop-v2';
  let stopped = false, worker, workerTried=false, pending=false, timer, game, current, action, saved, epoch=0, warmSteps=0;
  const read=()=>{
    try {
      const raw=sessionStorage.getItem(storageKey);
      if(!raw||raw.length>480000)return;
      const s=JSON.parse(raw);
      if(s && Number.isInteger(s.width) && s.width>=16 && s.width<=backdropMaxWidth && Number.isInteger(s.height) && s.height>=30 && s.height<=backdropMaxHeight &&
          Number.isSafeInteger(s.ply) && s.ply>=backdropOpening &&
          (s.board?.length===s.width*s.height && s.unitAt?.length===s.board.length ||
            Array.isArray(s.stones)&&s.stones.length%3===0&&s.stones.length<=s.width*s.height*3) &&
          (s.used?.length===8||s.used?.length===10) && s.available?.length===3 && s.jobIds?.length===3 && Array.isArray(s.units) && s.units.length<=600 &&
          (s.matches===undefined || Array.isArray(s.matches)&&s.matches.length<=6&&s.matches.every(m=>m&&m.n===7&&m.board?.length===49&&Array.isArray(m.score))))return upgradeBackdrop(s);
    } catch {}
  };
  const save=()=>{
    try {
      if(!saved||!layers.size||!bounds?.[0]||!bounds?.[1])return;
      sessionStorage.setItem(storageKey,JSON.stringify(saved));
      const groups=[...layers.values()].map(({group,previous})=>[
        group.classList.contains('ambient-red')?'red':'blue',
        group.hasAttribute('data-fading')?Number(getComputedStyle(group).opacity):1,
        previous[0],previous[1],previous[2],previous[3]??'',group.hasAttribute('data-ambient-match'),
      ]);
      sessionStorage.setItem(backdropPosterStorage,JSON.stringify({bounds,groups,grid}));
    } catch {}
  };
  let delay = 0, due = 0, bounds, grid, coverage=[],coverageSize='';
  const navigating = () => document.documentElement.hasAttribute('data-dots-navigating');
  const off = () => stopped || reduce.matches || contrast.matches || document.hidden || navigating() || document.documentElement.hasAttribute('data-menu-morph') || document.documentElement.dataset.motion==='off';
  const limit = (x,lo,hi) => Math.min(hi,Math.max(lo,x));
  const size = () => {
    const next = [host.clientWidth,host.clientHeight];
    if (!next[0] || !next[1] || (bounds && next[0]===bounds[0] && next[1]===bounds[1])) return false;
    bounds = next;
    display.setAttribute('viewBox','0 0 '+bounds.join(' '));
    return true;
  };
  const draw = (frame, animate = true) => {
    if (!bounds?.[0] || !bounds?.[1]) return;
    const [w,h]=bounds, board=frame.board, n=frame.width;
    const plane=backdropLattice(n,frame.height,w,h);
    const nextGrid=[plane.step,...plane.offset];
    if(!grid||nextGrid.some((v,i)=>v!==grid[i])) {
      grid=nextGrid;
      const style=document.body.style;
      style.setProperty('--dots-grid-step',grid[0]+'px');
      style.setProperty('--dots-grid-x',grid[1]+'px');
      style.setProperty('--dots-grid-y',grid[2]+'px');
    }
    const r=limit(plane.step*(w<700?.24:.26),2,12.2);
    const paths=new Map(), figures=new Map(frame.figures.map(f=>[f.id,f])), fadingDots=new Map(frame.fadingDots.map(dot=>[dot.id,dot.retireMs]));
    const placements=new Map(frame.figures.map(f=>[f.id,plane.place(f.box)]));
    const matchPlacements=new Map(), occupied=[...placements.values()].map(p=>p.box);
    for(const match of frame.matches){
      const mapped=plane.place(matchBox(match));
      if(occupied.some(box=>boxesOverlap(box,mapped.box,1)))continue;
      matchPlacements.set(match.id,mapped);occupied.push(mapped.box);
    }
    const coordinates=[], hidden=new Uint8Array(board.length), visiblePoints=[];
    const visible=(x,y)=>visiblePoints.push([Math.round((x-plane.origin[0])/plane.step),Math.round((y-plane.origin[1])/plane.step)]);
    const coord=i=>{
      if(coordinates[i])return coordinates[i];
      const x=i%n,y=Math.floor(i/n), figure=placements.get(frame.unitAt[i]);
      if(figure)return coordinates[i]=figure.point(x,y);
      const position=plane.scatter(x,y);
      // Keep old scatter behind a reserved match or drawing out of sight.
      hidden[i]=Number(occupied.some(box=>boxesOverlap(box,position.box,1)));
      return coordinates[i]=position.point(x,y);
    };
    const circle = (x,y,r) => 'M'+(x-r)+' '+y+'a'+r+' '+r+' 0 1 0 '+2*r+' 0a'+r+' '+r+' 0 1 0 '+(-2*r)+' 0';
    const path=(color,id)=>{
      const own=figures.has(id)||fadingDots.has(id), key=own?id:'base-'+color;
      if(!paths.has(key)) paths.set(key,{color,id:own?id:0,lines:['','','']});
      return paths.get(key).lines;
    };
    const figureMask=i=>figures.has(frame.unitAt[i]);
    for (let i=0;i<board.length;i++) {
      const value=board[i];
      if (!value) continue;
      const [x,y]=coord(i), c=value>2?value-2:value, small=r*.56, id=frame.unitAt[i];
      if (hidden[i])continue;
      visible(x,y);
      if (value>2) {path(c,id)[2]+=circle(x,y,small);continue;}
      path(c,id)[1]+=circle(x,y,r);
      if(figures.has(id))continue;
      for (const [dx,dy] of backdropNeighborSteps) {
        const xx=i%n+dx, j=i+dy*n+dx;
        if (xx<0||xx>=n||j>=board.length||board[j]!==c||figures.has(frame.unitAt[j])) continue;
        if (dx===-1&&dy&&mayCross(board,n,i,figureMask)) continue;
        const [xxp,yyp]=coord(j), other=frame.unitAt[j];
        if(hidden[j]||Math.hypot(xxp-x,yyp-y)>plane.step*2.7)continue;
        const linkLayer=fadingDots.has(id)?id:fadingDots.has(other)?other:0;
        path(c,linkLayer)[0]+='M'+x+' '+y+'L'+xxp+' '+yyp;
      }
    }
    for(const {id,color,links} of frame.figures) for(const [a,b] of links) {
      if(board[a]!==color||board[b]!==color)continue;
      const [x,y]=coord(a),[xx,yy]=coord(b);
      path(color,id)[0]+='M'+x+' '+y+'L'+xx+' '+yy;
    }
    const matchIds=new Set();
    for(const match of frame.matches) {
      const placement=matchPlacements.get(match.id);
      if(!match.moves||!placement)continue;
      const {id,n,board,score}=match;
      matchIds.add(id);
      const [left,top]=matchBox(match);
      const xy=i=>placement.point(left+i%n,top+Math.floor(i/n));
      for(let i=0;i<board.length;i++)if(board[i])visible(...xy(i));
      const cached=matchGeometry.get(id);
      if(cached?.moves===match.moves&&cached.w===w&&cached.h===h) {
        for(const [color,lines] of cached.lines)paths.set('match-'+id+'-'+color,{color,id,lines,match});
        continue;
      }
      const image=[];
      const tick=r*.36;
      const connections=exhibitionThreads(board,n,{allowCrossings:false});
      for(const color of [1,2]) {
        const lines=['','','','',''];
        if(score[color]){
          const {fill,outline}=territoryPaths(claim(board,n,color),board,color,n,xy);
          lines[3]=fill;lines[4]=outline;
        }
        for(let i=0;i<board.length;i++)if(board[i]===color||board[i]===color+2){
          const [x,y]=xy(i);
          if(board[i]>2){
            lines[2]+=circle(x,y,r*.57)+'M'+(x-tick)+' '+(y-tick)+'L'+(x+tick)+' '+(y+tick)+'M'+(x-tick)+' '+(y+tick)+'L'+(x+tick)+' '+(y-tick);
            continue;
          }
          lines[1]+=circle(x,y,r*.79);
        }
        for(const [i,j,owner] of connections)if(owner===color){
          const [x,y]=xy(i),[a,b]=xy(j);lines[0]+='M'+x+' '+y+'L'+a+' '+b;
        }
        image.push([color,lines]);
        paths.set('match-'+id+'-'+color,{color,id,lines,match});
      }
      matchGeometry.set(id,{moves:match.moves,w,h,lines:image});
    }
    for(const id of matchGeometry.keys())if(!matchIds.has(id))matchGeometry.delete(id);
    const coverageKey=plane.columns+'x'+plane.rows;
    if(coverageKey!==coverageSize){coverage=[];coverageSize=coverageKey;}
    coverage=backdropCoverage(plane.columns,plane.rows,visiblePoints,occupied,coverage);
    for(const [x,y,color] of coverage) {
      const [px,py]=plane.project(x,y);
      path(color,0)[1]+=circle(px,py,r*.84);
    }
    for(const [key,{color,id,lines,match}] of paths) {
      const figure=match?null:figures.get(id), node=layer(key,color,match?match.retireMs:figure?.retireMs??fadingDots.get(id),figure,match);
      if(!node.previous||node.previous[0]!==lines[0])node.links.setAttribute('d',lines[0]);
      if(!node.previous||node.previous[1]!==lines[1])node.stones.setAttribute('d',lines[1]);
      if(!node.previous||node.previous[2]!==lines[2])node.dead.setAttribute('d',lines[2]);
      if(match&&(!node.previous||node.previous[3]!==lines[3]))node.territory.setAttribute('d',lines[3]);
      if(match&&(!node.previous||node.previous[4]!==lines[4]))node.rim.setAttribute('d',lines[4]);
      node.previous=lines;
    }
    for(const [key,node] of layers) if(!paths.has(key)) {node.group.remove();node.claimGroup?.remove();layers.delete(key);}
    if (animate && frame.index>=0) {
      const [x,y]=coord(frame.index), color=colors[frame.color];
      const pulse=create('circle','ambient-pulse ambient-'+color+(frame.captured?' is-capture':''));
      pulse.setAttribute('cx',x);pulse.setAttribute('cy',y);pulse.setAttribute('r',r*1.35);
      if(!hidden[frame.index])drops.replaceChildren(pulse);
    }
    host.dataset.ply=String(frame.ply);
    host.toggleAttribute('data-forming',!!frame.formation);
    if(frame.formation)host.dataset.motif=frame.formation;
    else delete host.dataset.motif;
  };
  function arm() {
    clearTimeout(timer); timer=undefined;
    if (off()||pending||!action) return;
    due=performance.now()+delay;
    timer=setTimeout(()=>{timer=undefined;action();},delay);
  }
  function schedule(ms, callback) {delay=ms;action=callback;arm();}
  function apply(frame,snapshot,restored=false) {
    current=frame;
    saved=snapshot;
    const opening=!restored&&!host.dataset.ply&&!host.querySelector('.ambient-bridge');
    host.dataset.phase=opening?'opening':'playing';
    host.dataset.round='1';
    draw(frame,!opening&&!restored);
    host.querySelector('.ambient-bridge')?.remove();
    if (opening||restored) drops.replaceChildren();
    schedule(opening?backdropFadeIn:frame.captured?635:backdropMoveInterval,step);
  }
  function restore(snapshot) {
    pending=false;
    if(!snapshot)return false;
    try {
      game=createBackdropGame({...snapshot,checkpoint:snapshot});
      size();
      for(const node of layers.values()){node.group.remove();node.claimGroup?.remove();}
      layers.clear();matchGeometry.clear();
      apply(game.frame(),snapshot,true);
      return true;
    } catch {return false;}
  }
  function start() {
    size();
    if (!bounds?.[0]||!bounds?.[1]) {schedule(180,start);return;}
    const [w,h]=bounds, width=limit(Math.round(w/22),backdropMinWidth,backdropMaxWidth), height=limit(Math.round(h/22),backdropMinHeight,backdropMaxHeight);
    if (typeof Worker==='function'&&!workerTried) {
      workerTried=true;
      try {
        worker=connectWorker(({frame,snapshot,epoch:replyEpoch})=>{
          if(replyEpoch!==epoch)return;
          pending=false;
          if (frame) schedule(0,()=>apply(frame,snapshot));
        },()=>{worker=undefined;pending=false;if(!restore(saved))schedule(0,start);});
      } catch {}
    }
    if (worker) {
      pending=true;
      worker.postMessage({type:'backdrop-open',width,height,epoch,snapshot:saved});
      return;
    }
    if (game&&saved?.gallery===1) {apply(game.step(),game.checkpoint());return;}
    game??=createBackdropGame({width,height});
    warmSteps=0;
    warm();
  }
  function warm() {
    const frame=primeBackdrop(game,24);
    warmSteps+=24;
    if(readyGallery(frame)||warmSteps>=backdropWarmLimit(frame.width,frame.height))apply(frame,game.checkpoint());
    else schedule(0,warm);
  }
  function step() {
    if (worker) {
      pending=true;
      worker.postMessage({type:'backdrop-next',epoch,snapshot:game?saved:undefined});
      game=undefined;
    } else if (game) apply(game.step(),game.checkpoint());
    else schedule(0,start);
  }
  function sync() {
    if (off()) {
      if (timer!==undefined) delay=Math.max(0,due-performance.now());
      clearTimeout(timer);timer=undefined;
    } else if (timer===undefined) arm();
    host.toggleAttribute('data-paused',off());
  }
  new ResizeObserver(()=>{
    if (size() && current) draw(current,false);
  }).observe(host);
  document.addEventListener('dots-exhibition-pause',event=>{stopped=event.detail;sync();});
  document.addEventListener('visibilitychange',sync);
  window.addEventListener('dots-navigation-change',sync);
  window.addEventListener('dots-menu-view-change',sync);
  window.addEventListener('dots-motion-change',sync);
  reduce.addEventListener('change',sync); contrast.addEventListener('change',sync);
  window.addEventListener('pageswap',save);
  window.addEventListener('pagehide',save);
  window.addEventListener('pageshow',event=>{
    if(!event.persisted)return;
    epoch++;
    if(!restore(read()??saved)) schedule(220,start);
    sync();
  });
  if(restore(read())) {
    // Connect lazily once the saved drawing has already been painted. It
    // must not wait on a worker or jump a move during the navigation fade.
    if(typeof Worker==='function'||saved.gallery!==1) schedule(saved.gallery===1?480:0,start);
  } else schedule(0,start);
  sync();
}

let sharedWorker, workerUnavailable = false, channelId = 0;
const channels = new Map();

function connectWorker(receive, failed) {
  if (workerUnavailable) return null;
  if (!sharedWorker) {
    sharedWorker = new Worker(import.meta.url, { type: 'module', name: 'dots-menu-exhibition' });
    sharedWorker.addEventListener('message', ({ data }) => channels.get(data.channel)?.receive(data));
    sharedWorker.addEventListener('error', () => {
      sharedWorker.terminate();
      sharedWorker = undefined;
      workerUnavailable = true;
      for (const listener of channels.values()) listener.failed();
      channels.clear();
    });
  }
  const channel = ++channelId;
  channels.set(channel, { receive, failed });
  return { postMessage: message => sharedWorker.postMessage({ ...message, channel }) };
}

const slow = { initial: 420, move: 440, capture: 1280, resume: 360, finish: 2400, fade: 340, swap: 580 };
const art = typeof document === 'undefined' ? null : document.querySelector('.menu-art');
if (art) startReplay(art);
const background = typeof document === 'undefined' ? null : document.querySelector('.ambient-games');
if (background) mountBackdrop(background);

// One worker serves all demonstrations, with separate board states.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const games = new Map();
  self.addEventListener('message', ({ data }) => {
    const { channel, type } = data;
    if (type === 'reset') games.set(channel, createExhibition({ size: data.size, lastOpening: data.lastOpening }));
    if (type === 'backdrop-open' || type === 'backdrop-next') {
      const s=data.snapshot;
      let game=games.get(channel);
      if(type==='backdrop-open'||s||!game) {
        game=createBackdropGame(s?{width:s.width,height:s.height,checkpoint:s}:{width:data.width,height:data.height});
        games.set(channel,game);
      }
      const frame=type==='backdrop-open'&&s?.gallery!==1?primeBackdrop(game):game.step();
      self.postMessage({channel,frame,snapshot:game.checkpoint(),epoch:data.epoch});
      return;
    }
    const exhibition = games.get(channel);
    if (type === 'step' && exhibition) {
      const frame = exhibition.step();
      self.postMessage({ channel, frame, opening: exhibition.opening });
    }
  });
}

// For subdued ambient matches only, keep at most one diagonal per square.
// The close-up draws every live link, including different colors crossing.
function mayCross(board,n,i,excluded=()=>false){
  const a=i-1, b=i+n;
  return (board[a]===1 || board[a]===2) && board[a]===board[b] && !excluded(a) && !excluded(b);
}

export function exhibitionThreads(position, n, {allowCrossings=true}={}) {
  const edges=[];
  for(let i=0;i<position.length;i++){
    const color=position[i];
    if(color!==1&&color!==2)continue;
    const x=i%n;
    for(const [dx,dy] of backdropNeighborSteps){
      if(x+dx<0||x+dx>=n)continue;
      const j=i+dy*n+dx;
      if(position[j]!==color || (!allowCrossings&&dx===-1&&dy&&mayCross(position,n,i)))continue;
      edges.push([i,j,color]);
    }
  }
  return edges;
}

function startReplay(art, timing = slow) {
  const button = art.querySelector('.art-toggle');
  const buttonText = button?.querySelector('.art-toggle-text');
  const board = art.querySelector('.art-board');
  const grid = board.querySelectorAll('.art-board-grid');
  const trims = board.querySelectorAll('.art-trim');
  const field = board.querySelector('.art-field');
  const fallback = art.querySelector('.art-fallback');
  const stage = art.querySelector('.art-demo');
  const land = art.querySelector('.art-demo-land');
  const links = art.querySelector('.art-demo-links');
  const pieces = art.querySelector('.art-demo-pieces');
  const pulse = art.querySelector('.art-demo-pulse');
  const status = art.querySelector('.art-status');
  const counters = [null, art.querySelector('.art-red-score'), art.querySelector('.art-blue-score')];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const piecesByIndex = new Map(), areaByColor = new Map();
  const xy = n => 40 + n * 40;
  const format = n => String(n).padStart(2, '0');
  let game, gameNo = 0, lastOpening, worker, waiting = false, previousField;
  let asyncAvailable = typeof Worker === 'function';
  let timer, visible = true, paused = reduce.matches;
  let delay = timing.initial, due = 0, action = advance;
  const off = () => paused || !visible || document.body.dataset.menuView==='background' || document.documentElement.hasAttribute('data-menu-morph') || document.hidden || document.documentElement.hasAttribute('data-dots-navigating') || document.documentElement.dataset.motion==='off';

  function svg(tag, fields) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k,v] of Object.entries(fields)) node.setAttribute(k, v);
    return node;
  }
  function showState(text, score) {
    status.textContent = text;
    counters[1].textContent = score[1];
    counters[2].textContent = score[2];
  }
  function reset({animateField=false}={}) {
    const priorSize=game?.n;
    const size = exhibitionSize(Math.random, lastOpening);
    const morph=animateField&&field&&priorSize&&priorSize!==size&&!reduce.matches
      &&document.documentElement.dataset.motion!=='off';
    previousField?.remove();
    previousField=undefined;
    field?.classList.remove('art-field-arriving');
    if(morph){
      const ghost=field.cloneNode(true);
      ghost.setAttribute('class','art-field-departing');
      const normalized=svg('g',{transform:'scale('+(xy(size)/xy(priorSize))+')'});
      normalized.append(ghost);
      field.after(normalized);
      previousField=normalized;
      ghost.addEventListener('animationend',()=>normalized.remove(),{once:true});
      // Preserve the old border position while the new grid subdivides.
      const fraction=n=>(n-1)/(n+1);
      field.style.setProperty('--art-field-from',String(fraction(priorSize)/fraction(size)));
      field.classList.add('art-field-arriving');
    }
    if (!worker && asyncAvailable) {
      try {
        worker = connectWorker(({ frame, opening }) => {
          waiting = false;
          lastOpening = opening;
          if (frame) schedule(0, () => present(frame));
        }, () => {
          worker = undefined;
          asyncAvailable = waiting = false;
          reset();
          schedule(timing.resume, advance);
        });
        if (!worker) asyncAvailable = false;
      } catch { asyncAvailable = false; }
    }
    if (worker) {
      game = { n: size };
      worker.postMessage({ type: 'reset', size, lastOpening });
    } else game = createExhibition({ size, lastOpening });
    gameNo++;
    art.dataset.round = String(gameNo);
    art.dataset.boardSize = String(size);
    art.dataset.ply = '0';
    const width = xy(game.n);
    board.style.setProperty('--art-stroke', String(game.n / 8));
    board.setAttribute('viewBox', '0 0 ' + width + ' ' + width);
    grid.forEach((rect, i) => {
      const span = (game.n - 1) * 40 + (i === 0 ? 1 : 0);
      rect.setAttribute('width', span);
      rect.setAttribute('height', span);
    });
    const start=width/2-8,end=xy(game.n-1)+.5;
    trims[0]?.setAttribute('d','M'+start+' 39.5h16 M39.5 '+start+'v16');
    trims[1]?.setAttribute('d','M'+start+' '+end+'h16 M'+end+' '+start+'v16');
    art.dataset.turn='red';
    fallback.setAttribute('display', 'none');
    stage.removeAttribute('display');
    piecesByIndex.clear();
    areaByColor.clear();
    for (const layer of [land, links, pieces, pulse]) layer.replaceChildren();
    showState(game.n + ' × ' + game.n + ' · Игра ' + format(gameNo), [0,0,0]);
  }
  function drawLinks(position) {
    const paths = ['', '', ''];
    const n = game.n;
    for (const [i,j,color] of exhibitionThreads(position,n)) {
      const a=piecesByIndex.get(i), b=piecesByIndex.get(j);
      paths[color] += 'M' + xy(a.x) + ' ' + xy(a.y) + 'L' + xy(b.x) + ' ' + xy(b.y);
    }
    for (const color of [1,2]) {
      let path = links.children[color - 1];
      if (!path) { path = svg('path', { class: 'art-' + colors[color] }); links.append(path); }
      if (path.getAttribute('d') !== paths[color]) path.setAttribute('d', paths[color]);
    }
  }
  function drawTerritory(frame) {
    for (const c of [1,2]) {
      const n=game.n;
      const { fill, outline } = territoryPaths(frame.masks[c], frame.board, c,n,i=>[xy(i%n),xy(Math.floor(i/n))]);
      const old = areaByColor.get(c);
      if (old?.fill === fill) continue;
      old?.node.remove();
      if (!fill) { areaByColor.delete(c); continue; }
      const node = svg('g', { class: 'art-' + colors[c] + (frame.captured[c] ? ' is-capture' : '') });
      node.append(svg('path', { d: fill, class: 'art-demo-fill' }),
        svg('path', { d: outline, class: 'art-demo-outline', pathLength: 1 }));
      areaByColor.set(c, { fill, node });
      land.append(node);
    }
  }
  function drawMove(frame) {
    const x = frame.index % game.n, y = Math.floor(frame.index / game.n);
    const group = svg('g', { class: 'art-' + frame.color + ' art-demo-point', transform: 'translate(' + xy(x) + ' ' + xy(y) + ')' });
    group.append(svg('circle', { r: 6.3, class: 'art-stone is-new' }),
      svg('path', { d: 'M-2.8 -2.8L2.8 2.8 M-2.8 2.8L2.8 -2.8', class: 'art-dead-cross' }));
    piecesByIndex.set(frame.index, { x, y, group });
    pieces.append(group);
    for (const [i, piece] of piecesByIndex) piece.group.classList.toggle('is-dead', frame.board[i] > 2);
    pulse.replaceChildren(svg('circle', { cx: xy(x), cy: xy(y), r: 9, class: 'art-demo-halo art-' + frame.color }));
    drawTerritory(frame);
    drawLinks(frame.board);
    art.dataset.ply = String(frame.ply);
  }

  function arm() {
    clearTimeout(timer);
    if (off() || waiting) return;
    due = performance.now() + delay;
    timer = setTimeout(() => { timer = undefined; action(); }, delay);
  }
  function schedule(ms, callback) {
    delay = ms;
    action = callback;
    arm();
  }
  function advance() {
    if (worker) {
      waiting = true;
      worker.postMessage({ type: 'step' });
      return;
    }
    const frame = game.step();
    lastOpening = game.opening;
    present(frame);
  }
  function present(frame) {
    drawMove(frame);
    art.dataset.turn=frame.color==='red'?'blue':'red';
    const captured = frame.captured[1] + frame.captured[2];
    showState(captured ? 'Захват +' + captured
      : frame.revived ? 'Ожили +' + frame.revived : 'Ход ' + format(frame.ply), frame.score);
    if (!frame.ended) {
      const cadence = frame.ply < 10 ? -80 : frame.ply > game.n*game.n*.62 ? -195 : 0;
      schedule(captured || frame.revived ? timing.capture : timing.move + cadence, advance);
    } else {
      schedule(captured ? timing.capture : timing.resume, () => {
        showState(frame.score[1]===frame.score[2] ? 'Ничья' : frame.score[1]>frame.score[2] ? 'Красные победили' : 'Синие победили', frame.score);
        schedule(timing.finish, () => {
          board.classList.add('art-resetting');
          schedule(timing.fade, () => {
            reset({animateField:true});
            board.classList.remove('art-resetting');
            schedule(timing.swap, advance);
          });
        });
      });
    }
  }

  function suspend() {
    if (timer !== undefined) delay = Math.max(0, due - performance.now());
    clearTimeout(timer);
    timer = undefined;
  }
  function sync() {
    if(reduce.matches||document.documentElement.dataset.motion==='off'){
      previousField?.remove();
      field?.classList.remove('art-field-arriving');
    }
    art.dataset.paused = String(off());
    if (button) {
      (buttonText ?? button).textContent = paused ? 'Смотреть' : 'Пауза';
      button.setAttribute('aria-label', paused ? 'Смотреть демонстрационные партии' : 'Поставить демонстрационные партии на паузу');
    }
    if (off()) suspend();
    else if (timer === undefined) arm();
  }
  function setPaused(next) {
    paused = next;
    if (!paused && !game) reset();
    sync();
  }
  button?.addEventListener('click', () => {
    setPaused(!paused);
    document.dispatchEvent(new CustomEvent('dots-exhibition-pause', { detail: paused }));
  });
  if (!button) document.addEventListener('dots-exhibition-pause', event => setPaused(event.detail || reduce.matches));
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('dots-navigation-change',sync);
  window.addEventListener('dots-motion-change',sync);
  reduce.addEventListener('change', () => {
    if (reduce.matches) paused = true;
    sync();
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    }).observe(art);
  }
  if (button) button.hidden = false;
  if (!paused) reset();
  sync();
}

/* Home-only presentation modes. Keep both live boards mounted and keep
 * double-clicks on links and controls available to their usual handlers. */
function mountMenuViews(page) {
  const shell=page.querySelector(".menu-shell");
  if(!shell)return;
  const root=document.documentElement;
  const reduce=matchMedia("(prefers-reduced-motion: reduce)");
  const clickable="a, button, input, select, summary, label, textarea, [role=button], [contenteditable]";
  let moving, queued, scroll=0, down, first, touchAt=0;
  const current=()=>page.dataset.menuView;
  const canAnimate=()=>root.dataset.motion!=="off"&&!reduce.matches&&!document.hidden;
  const signal=()=>window.dispatchEvent(new Event("dots-menu-view-change"));
  function applyView(view) {
    const prev=current();
    if(prev===view)return;
    if(view==="background"){
      scroll=window.scrollY;
      if(shell.contains(document.activeElement))document.activeElement?.blur();
    }
    shell.inert=view==="background";
    page.dataset.menuView=view;
    if(prev==="background")window.scrollTo({top:scroll,behavior:"instant"});
  }
  const clipping=({top,right,bottom,left})=>{
    const insets=[top,innerWidth-right,innerHeight-bottom,left].map(x=>Math.max(0,Math.round(x))+"px");
    return "inset("+insets.join(" ")+" round 24px)";
  };
  function finish(state){
    if(moving!==state)return;
    moving=undefined;
    state.animations.forEach(animation=>animation.cancel());
    state.veil.remove();
    applyView(state.view);
    delete root.dataset.menuMorph;
    signal();
    const next=queued;queued=undefined;
    if(next&&next!==current())show(next);
  }
  function show(view) {
    if(moving){queued=view;return;}
    const prev=current();
    if(prev===view)return;
    if(!prev||prev==="background"||view==="background"||!canAnimate()||typeof shell.animate!=="function"||!globalThis.CSS?.supports("clip-path", "inset(5px round 2px)")){
      applyView(view);signal();return;
    }
    // The content stays at its real dimensions; only the lightweight frame
    // changes shape. Layout switches once, behind that frame.
    const from=clipping(shell.getBoundingClientRect());
    const veil=document.createElement("div");
    veil.className="menu-morph-veil";veil.setAttribute("aria-hidden","true");
    veil.style.clipPath=from;page.append(veil);
    const state=moving={view,veil,animations:[]};
    delete root.dataset.dotsIntro;
    root.dataset.menuMorph="leaving";signal();
    const play=(el,keyframes,options)=>{
      const a=el.animate(keyframes,{fill:"both",...options});state.animations.push(a);return a;
    };
    void (async()=>{
      await play(shell,[{opacity:1},{opacity:0}],{duration:92,easing:"ease-out"}).finished;
      if(moving!==state)return;
      root.dataset.menuMorph="frame";
      applyView(view);
      const to=clipping(shell.getBoundingClientRect());
      await play(veil,[{clipPath:from},{clipPath:to}],{duration:246,easing:"cubic-bezier(.22,.72,.24,1)"}).finished;
      if(moving!==state)return;
      root.dataset.menuMorph="arriving";
      await play(shell,[{opacity:0},{opacity:1}],{duration:164,easing:"ease-out"}).finished;
      finish(state);
    })().catch(()=>finish(state));
  }
  window.addEventListener("resize",()=>{if(moving)finish(moving);});
  const followMotion=()=>{if(moving&&!canAnimate())finish(moving);};
  window.addEventListener("dots-motion-change",followMotion);
  reduce.addEventListener("change",followMotion);
  document.addEventListener("visibilitychange",followMotion);
  function zone(target){
    if(!(target instanceof Element)||target.closest(clickable))return null;
    return shell.contains(target)?"expanded":"background";
  }
  function toggle(view){ show((queued??moving?.view??current())===view?"normal":view); }
  page.addEventListener("dblclick",event=>{
    if(event.button!==0||(touchAt&&performance.now()-touchAt<550))return;
    const view=zone(event.target);
    if(!view)return;
    event.preventDefault();
    const selection=window.getSelection();
    if(selection?.anchorNode&&shell.contains(selection.anchorNode))selection.removeAllRanges();
    toggle(view);
  });
  page.addEventListener("pointerdown",event=>{
    if(event.pointerType!=="touch")return;
    if(!event.isPrimary){down=first=undefined;return;}
    const view=zone(event.target);
    if(!view){down=first=undefined;return;}
    down={id:event.pointerId,x:event.clientX,y:event.clientY,view,at:performance.now()};
  },{passive:true});
  page.addEventListener("pointercancel",()=>{down=first=undefined;});
  page.addEventListener("pointerup",event=>{
    if(!down||event.pointerId!==down.id||event.pointerType!=="touch")return;
    const p=down, now=performance.now();
    down=undefined;
    if(now-p.at>270||Math.hypot(event.clientX-p.x,event.clientY-p.y)>15){first=undefined;return;}
    if(first?.view===p.view&&now-first.at<350&&Math.hypot(first.x-p.x,first.y-p.y)<32){
      first=undefined;touchAt=now;toggle(p.view);
    }else first={...p,at:now};
  },{passive:true});
  show("normal");
}

if (typeof document !== "undefined" && document.body?.classList.contains("menu-page")) mountMenuViews(document.body);
