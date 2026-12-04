(()=>{
const cv=document.getElementById("bg"),ctx=cv.getContext("2d"),root=document.documentElement;
const reduce=matchMedia("(prefers-reduced-motion:reduce)").matches;
const m={x:-999,y:-999,sx:-999,sy:-999,on:false},col={a:"#3B4CCA",l:"#5B667A"},N=[],R=[];
let W,H,boost=1,tick=0,mag=false;
const css=v=>getComputedStyle(root).getPropertyValue(v).trim(),hex=c=>/^#[0-9a-f]{6}$/i.test(c);
function size(){const d=Math.min(devicePixelRatio||1,2);W=innerWidth;H=innerHeight;cv.width=W*d;cv.height=H*d;ctx.setTransform(d,0,0,d,0,0);
 const n=Math.min(110,Math.round(W*H/15000));while(N.length<n){const bx=(Math.random()-.5)*.35,by=(Math.random()-.5)*.35;N.push({x:Math.random()*W,y:Math.random()*H,bx,by,vx:bx,vy:by})}N.length=n;if(reduce)frame()}
function burst(x,y){R.push({x,y,r:0});for(const p of N){const dx=p.x-x,dy=p.y-y,d=Math.hypot(dx,dy);if(d<240&&d>0){const f=(240-d)/240*5;p.vx+=dx/d*f;p.vy+=dy/d*f}}}
function frame(){
 if(tick++%45===0){const a=css("--acc"),l=css("--mute");if(hex(a))col.a=a;if(hex(l))col.l=l;boost=document.body.classList.contains("think")?2.4:1}
 ctx.clearRect(0,0,W,H);m.sx+=(m.x-m.sx)*.12;m.sy+=(m.y-m.sy)*.12;
 if(m.on){const g=ctx.createRadialGradient(m.sx,m.sy,0,m.sx,m.sy,260);g.addColorStop(0,col.a+"30");g.addColorStop(1,col.a+"00");ctx.globalAlpha=1;ctx.fillStyle=g;ctx.fillRect(m.sx-260,m.sy-260,520,520)}
 for(const p of N){
  if(!reduce){p.vx+=(p.bx*boost-p.vx)*.03;p.vy+=(p.by*boost-p.vy)*.03;p.x+=p.vx;p.y+=p.vy;
   if(p.x<0||p.x>W){p.bx*=-1;p.vx*=-1}if(p.y<0||p.y>H){p.by*=-1;p.vy*=-1}
   if(m.on){const dx=m.sx-p.x,dy=m.sy-p.y,d=Math.hypot(dx,dy);if(d<170&&d>40){p.x+=dx/d*.35;p.y+=dy/d*.35}}}}
 ctx.lineWidth=1;ctx.strokeStyle=col.l;ctx.fillStyle=col.l;
 for(let i=0;i<N.length;i++){const a=N[i];
  for(let j=i+1;j<N.length;j++){const b=N[j],d=Math.hypot(a.x-b.x,a.y-b.y);if(d<125){ctx.globalAlpha=(1-d/125)*.3;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke()}}
  ctx.globalAlpha=.5;ctx.fillRect(a.x-1,a.y-1,2,2)}
 if(m.on){ctx.strokeStyle=col.a;ctx.fillStyle=col.a;
  for(const p of N){const d=Math.hypot(p.x-m.sx,p.y-m.sy);if(d<170){ctx.globalAlpha=(1-d/170)*.85;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(m.sx,m.sy);ctx.stroke();ctx.fillRect(p.x-1.5,p.y-1.5,3,3)}}}
 for(let i=R.length-1;i>=0;i--){const r=R[i];r.r+=7;if(r.r>260){R.splice(i,1);continue}ctx.globalAlpha=1-r.r/260;ctx.strokeStyle=col.a;ctx.beginPath();ctx.arc(r.x,r.y,r.r,0,6.283);ctx.stroke()}
 ctx.globalAlpha=1;if(!reduce)requestAnimationFrame(frame)}
function magnet(){mag=false;if(reduce)return;
 document.querySelectorAll("button,.btn").forEach(b=>{const r=b.getBoundingClientRect(),dx=m.x-(r.left+r.width/2),dy=m.y-(r.top+r.height/2),d=Math.hypot(dx,dy);
  const k=m.on&&d<90&&!b.disabled?(1-d/90)*.22:0;b.style.transform=k?`translate(${dx*k}px,${dy*k}px)`:""})}
addEventListener("pointermove",e=>{m.x=e.clientX;m.y=e.clientY;if(!m.on){m.on=true;m.sx=m.x;m.sy=m.y}
 const c=e.target.closest&&e.target.closest(".card");if(c){const r=c.getBoundingClientRect();c.style.setProperty("--mx",e.clientX-r.left+"px");c.style.setProperty("--my",e.clientY-r.top+"px")}
 const h=document.querySelector("h1");if(h){const r=h.getBoundingClientRect();h.style.setProperty("--hx",e.clientX-r.left+"px");h.style.setProperty("--hy",e.clientY-r.top+"px")}
 if(e.pointerType!=="touch"&&!mag){mag=true;requestAnimationFrame(magnet)}},{passive:true});
root.addEventListener("mouseleave",()=>{m.on=false;magnet()});
addEventListener("pointerdown",e=>{if(!reduce&&!e.target.closest("input,textarea,button,label,a,select"))burst(e.clientX,e.clientY)});
addEventListener("resize",size);size();if(!reduce)requestAnimationFrame(frame);
})();
