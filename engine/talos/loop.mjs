export function refineLoop(model,result,opts={}){
  const E=model.engine;if(!E.cfg.loop||!result?.extract)return null;
  const dag=result.extract();if(!dag)return null;
  const ends=new Map();let goalP=0;
  (function walk(id,s,p){const n=dag.nodes[id];if(!n.choice){if(s.score>=model.target)goalP+=p;return;}
    const bs=model.branches(s,n.choice);
    for(const e of n.edges){const b=bs.find(x=>x.index===e.index)??bs[e.index];const q=p*e.p;
      if(b.s.done&&!s.done&&(E.describe(b.s).loopTurn??0)===0){const k=b.s.key;const o=ends.get(k);if(o)o.p+=q;else ends.set(k,{p:q,s:b.s});continue;}
      walk(e.next,b.s,q);}})(dag.root,model.root,1);
  const list=[...ends.values()].sort((a,b)=>b.p-a.p);const t0=Date.now(),maxMs=opts.maxMs??30000;let refined=0,timedOut=0,gain=0,pEx=goalP;
  for(const x of list){x.loopOnly=E.loopOnly(x.s);x.lb=x.s.lsc||0;
    {const left=maxMs-(Date.now()-t0);x.exact=left>0?E.loopExact(x.s,left):null;if(x.exact===null)timedOut++;else refined++;}
    const v=x.exact??x.lb;gain+=x.p*(v-x.lb);if(Number.isFinite(model.target)&&x.s.score-x.lb+v>=model.target)pEx+=x.p;}
  return {ends:list.length,leftoverEnds:list.filter(x=>!x.loopOnly).length,refined,timedOut,expectedGain:gain,pExact:Number.isFinite(model.target)?pEx:null,
    list:list.map(x=>({p:x.p,loopOnly:x.loopOnly,lb:x.lb,exact:x.exact,score:x.s.score}))};
}

export function solveLoopTwoPass(model,solve,opts={}){
  const E=model.engine;if(!E.cfg.loop)return {result:solve(model)};
  E.clearLoopExact();E.loopCollect(true);let first;try{first=solve(model);}finally{E.loopCollect(false);}
  const cands=[...E.loopCandidates(opts.rank??'opt',opts.rankBudget??100),...(opts.onlyEnds===false?[]:E.loopOnlyCandidates().map(c=>{const g=E.loopGreedy(c.s);return {...c,opt:g,est:c.acc+g,loopOnly:true};}))];if(!cands.length)return {result:first,first,candidates:0,refinedTop:[],refine:refineLoop(model,first,opts)};
  cands.sort((a,b)=>(opts.sortBy==='loop'?b.opt-a.opt:b.est-a.est)||b.opt-a.opt);
  const top=cands.slice(0,opts.topK??100),t0=Date.now(),ms=opts.exactMs??60000,out=[];
  for(const c of top)c.used=c.loopOnly?c.opt:E.cfg.loop.leftoverBudget>0?E.loopValue(c.s):0;
  for(const c of top){const left=ms-(Date.now()-t0);if(left<=0)break;const v=E.loopExact(c.s,left);if(v===null)break;E.setLoopExact(c.key,E.loopDistExact(c.s));out.push({acc:c.acc,opt:c.opt,est:c.est,used:c.used,exact:v,loopOnly:!!c.loopOnly});}
  if(!out.some(x=>x.exact>x.used)){E.clearLoopExact();return {result:first,first,candidates:cands.length,refinedTop:out,refine:refineLoop(model,first,opts)};}
  const result=solve(model);
  return {result,first,candidates:cands.length,refinedTop:out,refine:refineLoop(model,result,opts)};
}

export function evalPolicyWithLoop(model,result){
  const E=model.engine;const dag=result?.extract?.();if(!dag)return null;const T=model.target;const memo=new Map();
  const keyOf=k=>{try{return JSON.parse(k)[0];}catch(e){return null;}};
  function f(id,s){const mk=id+'|'+s.key+'|'+s.score;const m=memo.get(mk);if(m!==undefined)return m;const n=dag.nodes[id];let p=0;
    if(!n.choice){if(s.score>=T)p=1;else if(!s.done){for(const b of E.transition(s,{type:'endTurn',name:'ターン終了'}).branches)if(b.s.score>=T)p+=b.p[0]/b.p[1];}}
    else{const bs=model.branches(s,n.choice);for(const e of n.edges){const k=keyOf(e.key);const b=bs.find(x=>x.s.key===k)??bs[e.index];p+=e.p*f(e.next,b.s);}}
    memo.set(mk,p);return p;}
  return f(dag.root,model.root);}
export function solveLoopSafe(model,solve,opts={}){
  const E=model.engine;const total=opts.maxMs??60000,frac=opts.noLoopFrac??0.4,t0=Date.now();
  if(!E.cfg.loop)return {result:solve(model,total),which:'noLoop'};
  E.setLoopActive(false);let r0;try{r0=solve(model,Math.max(1,Math.floor(total*frac)));}finally{E.setLoopActive(true);}
  const p0=r0?.best?evalPolicyWithLoop(model,r0):0;
  const r1=solve(model,Math.max(1,total-(Date.now()-t0)));const p1=r1?.best?.pNum??0;
  return p0>p1?{result:r0,which:'noLoop',pLoop:p0,pNoLoopSolve:r0.best?.pNum,pLoopSolve:p1,loopResult:r1}:{result:r1,which:'loop',pLoop:p1,pNoLoopPolicy:p0,noLoopResult:r0};
}

function exactEnd(E,s,deadline){if(!s.done||(E.describe(s).loopTurn??0)!==0)return 0;
  const left=deadline-Date.now();if(left<=0)return 0;const v=E.loopExact(s,left);return v===null?0:v-(s.lsc||0);}
const zonesOf=(E,s)=>E.canon(s).split('\x01').slice(0,6).join('\x01');
export function evalPolicyOnLoop(modelL,model0,result,opts={}){
  const EL=modelL.engine,E0=model0.engine;const dag=result?.extract?.();if(!dag)return null;const T=modelL.target;
  const same=EL===E0;const stats={fallback:0,ends:0,exactEnds:0,timedOut:0,cut:0};const hard=opts.deadline??Infinity;let tick=0;
  const G=new Map();
  const ENDS=new Map();
  const addEnd=(node,s,q)=>{const k=s.key+'|'+s.score;let e=ENDS.get(k);if(!e){e={s,base:s.score-(s.lsc||0),mass:0};ENDS.set(k,e);stats.ends++;}node.ends.push([k,q]);};
  const endHere=(node,sL,q)=>{if(sL.done)return;for(const b of EL.transition(sL,{type:'endTurn',name:'ターン終了'}).branches)addEnd(node,b.s,q*b.p[0]/b.p[1]);};
  function build(id,s0,sL){const mk=id+'|'+sL.key+'|'+sL.score;if(G.has(mk))return mk;const node={goal:0,kids:[],ends:[]};G.set(mk,node);const n=dag.nodes[id];
    if(sL.score>=T)node.goal=1;
    else if((++tick&255)===0&&Date.now()>hard||stats.cut&&Date.now()>hard){stats.cut++;}
    else if(!n.choice)endHere(node,sL,1);
    else{const want=E0.canonAct(n.choice);const aL=same?n.choice:modelL.choices(sL).find(a=>EL.canonAct(a.raw??a)===want);
      if(!aL){stats.fallback++;endHere(node,sL,1);}
      else{const b0=model0.branches(s0,n.choice);const bL=same?b0:modelL.branches(sL,aL);
        const idx0=new Map();n.edges.forEach(e=>{const b=b0.find(x=>x.index===e.index)??b0[e.index];idx0.set(same?b.s.key+'|'+b.s.score:zonesOf(E0,b.s),{e,b});});
        for(const b of bL){const hit=idx0.get(same?b.s.key+'|'+b.s.score:zonesOf(EL,b.s));const q=b.pFloat;
          if(b.s.done&&!sL.done&&(EL.describe(b.s).loopTurn??0)===0){addEnd(node,b.s,q);continue;}
          if(!hit){stats.fallback++;if(b.s.score>=T)node.goal+=q;else endHere(node,b.s,q);continue;}
          node.kids.push([build(hit.e.next,hit.b.s,b.s),q]);}}}
    return mk;}
  const root=build(dag.root,model0.root,modelL.root);
  const order=[],seen=new Set();(function dfs(k){if(seen.has(k))return;seen.add(k);for(const [c] of G.get(k).kids)dfs(c);order.push(k);})(root);
  const mass=new Map([[root,1]]);let pGoal=0;
  for(let i=order.length-1;i>=0;i--){const k=order[i],m=mass.get(k)||0;if(!m)continue;const node=G.get(k);pGoal+=m*node.goal;
    for(const [c,q] of node.kids)mass.set(c,(mass.get(c)||0)+m*q);for(const [e,q] of node.ends)ENDS.get(e).mass+=m*q;}
  const list=[...ENDS.values()].sort((a,b)=>b.mass-a.mass);const tot=list.reduce((a,e)=>a+e.mass,0);
  const deadline=Date.now()+(opts.exactMs??60000),per=opts.perEndMs??2000,cov=opts.coverage??0.95;let done=0,p=pGoal,pMean=pGoal,rnd=0;const loops=[];
  const noLoop=!EL.cfg.loop?.trials?.length;
  for(const e of list){let v=null,sure=null,reach=null;
    if(noLoop){v=0;sure=0;done+=e.mass;}
    else if(done<cov*tot&&Date.now()<deadline){const t1=Math.min(per,deadline-Date.now());v=EL.loopExact(e.s,t1);
      if(v!==null){reach=EL.loopReachExact(e.s,T-e.base,Math.max(1,Math.min(per,deadline-Date.now())));}
      if(v===null||reach===null){stats.timedOut++;v=null;reach=null;}else{stats.exactEnds++;done+=e.mass;}}
    if(v===null){const late=Date.now()>=hard;if(late)stats.lateEnds=(stats.lateEnds||0)+1;
      if(late){v=0;sure=0;}
      else{const lim=()=>Math.min(per,Math.max(1,hard-Date.now()));reach=EL.loopGreedyReachTimed(e.s,T-e.base,lim());
        if(reach!==null){stats.greedyReach=(stats.greedyReach||0)+1;v=Date.now()<hard?EL.loopGreedyTimed(e.s,lim()):null;if(v===null)v=reach>=1?T-e.base:0;}
        else{stats.greedyCut=(stats.greedyCut||0)+1;v=0;sure=0;}}}
    if(reach!==null){const rb=e.base+v>=T?1:0;if(Math.abs(reach-rb)>1e-12)rnd+=e.mass;loops.push({v,reach,w:e.mass});if(e.base+v>=T)pMean+=e.mass;p+=e.mass*reach;continue;}
    if(sure<v-1e-9)rnd+=e.mass;
    loops.push({v,sure,w:e.mass});if(e.base+v>=T)pMean+=e.mass;if(e.base+sure>=T)p+=e.mass;}
  return {p,pMean,randomShare:tot?rnd/tot:0,exactShare:tot?done/tot:1,endMass:tot,stats,loops};}
export function solveLoopSafe2(data,setup,target,makeModel,solve,opts={}){
  const total=opts.maxMs??60000,t0=Date.now();const {loop,...setup0}=setup;
  const m0=makeModel(data,setup0,target);const r0=solve(m0,Math.max(1,Math.floor(total*(opts.noLoopFrac??0.2))));
  const mL=makeModel(data,setup,target);const left=()=>Math.max(1,total-(Date.now()-t0));
  const r1=solve(mL,Math.max(1,Math.floor(left()*(1-(opts.evalFrac??0.15)))));
  const e0=r0?.best?evalPolicyOnLoop(mL,m0,r0,{exactMs:left()/2}):{p:0};const e1=r1?.best?evalPolicyOnLoop(mL,mL,r1,{exactMs:left()}):{p:0};
  const pick=e0.p>e1.p?'noLoop':'loop';
  return {which:pick,result:pick==='noLoop'?r0:r1,model:pick==='noLoop'?m0:mL,pLoop:Math.max(e0.p,e1.p),noLoop:{p:r0?.best?.pNum??0,pOnLoop:e0.p,stats:e0.stats,solver:r0?.solver},loop:{p:r1?.best?.pNum??0,pOnLoop:e1.p,stats:e1.stats,solver:r1?.solver},ms:Date.now()-t0};
}

export function solveLoopBPrime(data,setup,target,makeModel,solve,opts={}){
  const total=opts.maxMs??60000,t0=Date.now();const {loop,...setup0}=setup;const evalMs=opts.evalMs??Math.floor(total*0.1);
  const mL=makeModel(data,setup,target);const m1=makeModel(data,setup0,target);
  const r1=solve(m1,Math.max(1,Math.floor((total-2*evalMs)*(opts.firstFrac??0.5))));const e1=r1?.best?evalPolicyOnLoop(mL,m1,r1,{exactMs:evalMs}):{p:0,loops:[]};
  const all=e1.loops.map(x=>x.v).sort((a,b)=>a-b),vs=all.filter(v=>v>0);const L=vs.length?Math.floor(vs[Math.floor((opts.q??0.1)*(vs.length-1))]):0;
  const cands=[{lab:'目標 T',p:e1.p,pNoLoop:r1?.best?.pNum??0,result:r1,model:m1,solver:r1?.solver}];
  if(L>0){const m2=makeModel(data,setup0,Math.max(1,target-L));const r2=solve(m2,Math.max(1,total-(Date.now()-t0)-evalMs));
    if(r2?.best){const e2=evalPolicyOnLoop(mL,m2,r2,{exactMs:evalMs});cands.push({lab:'目標 T−'+L,p:e2.p,pNoLoop:r2.best.pNum,result:r2,model:m2,solver:r2.solver});}}
  const best=cands.reduce((a,b)=>b.p>a.p?b:a);
  return {best,cands:cands.map(c=>({lab:c.lab,p:c.p,pNoLoop:c.pNoLoop,solver:c.solver})),L,loopSpread:vs.length?[vs[0],vs[vs.length-1]]:null,zeroShare:all.length?(all.length-vs.length)/all.length:null,ms:Date.now()-t0};
}

export function solveLoopTab(data,setup,target,opts={}){
  const {tecnaiModel,solveAegis}=opts.lib;const total=opts.maxMs??300000,t0=Date.now();const left=()=>Math.max(1,total-(Date.now()-t0));
  if(!setup.loop||!Array.isArray(setup.loop.trials))throw Error('ループのタブ：setup.loop.trials（ループの各ターンの試験倍率）が要ります');
  const m=tecnaiModel(data,setup,target);const E=m.engine;
  if(E.setLoopPlans)E.setLoopPlans(opts.loopPlans??true);
  if(E.setExactLimits)E.setExactLimits(opts.exactEndMs??Math.max(1000,Math.floor(total*0.05)),opts.exactSearchMs??Math.floor(total*0.15));
  const O={order:opts.order??['p','a'],criterion:'max',caps:opts.caps??[20000,50000,100000],maxEstMiB:opts.maxEstMiB??5000,capKeepProv:opts.capKeepProv??true,...(opts.aegis||{})};
  const times={};let tp=Date.now();const lap=k=>{const n=Date.now();times[k]=n-tp;tp=n;};
  const emit=snap=>{if(opts.onUpdate)try{E.quietly(()=>opts.onUpdate({...snap,model:m}));}catch(e){}};const stop=()=>!!opts.shouldStop?.();
  const stageOf0=r=>{if(!r||r.noAnswer)return null;if(r.kind==='optimal'||r.optimalityProven)return '厳密';const sv=r.solver??'';const m1=/層の上限 (\d+)/.exec(sv);return m1?+m1[1]:/Javelin/.test(sv)?'Javelin':sv?'厳密':null;};
  E.clearLoopExact();E.loopCollect(true);let first;try{first=solveAegis(m,{...O,maxMs:Math.floor(total*(opts.firstFrac??0.85)),onUpdate:r=>emit({phase:'1回目',p:E.cfg.loop.dist!==false&&!E.cfg.loop.leftoverBudget?r?.best?.pNum??null:null,pMean:null,exactShare:null,source:'1回目',stage:stageOf0(r),result:r})});}finally{E.loopCollect(false);}lap('first');
  const early=()=>{const e=first?.best||first?.noAnswer?evalPolicyOnLoop(m,m,first,{exactMs:Math.max(1000,Math.min(Math.floor(total*0.03),left()/2)),deadline:t0+total}):{p:0,pMean:0,exactShare:1};
    const ps=E.cfg.loop.dist!==false&&!E.cfg.loop.leftoverBudget?first?.best?.pNum??0:0;
    return {noAnswer:!!first?.noAnswer,p:Math.max(e.p,ps),pMean:Math.max(e.pMean??0,e.p,ps),randomShare:e.randomShare??0,exactShare:e.exactShare,source:'1回目',stage:stageOf0(first),stageMax:(O.caps||[]).at(-1)??null,stopped:true,
      first:{p:e.p,pMean:e.pMean,exactShare:e.exactShare,solver:first?.solver,stage:stageOf0(first)},second:null,result:first,model:m,notes:E.notes,ms:Date.now()-t0,times};};
  if(!first?.best){const a={type:'endTurn',name:'ターン終了'};const bs=m.branches(m.root,a);
    const nodes=[{id:0,key:m.v6key(m.root),choice:a,edges:bs.map((b,i)=>({index:b.index,p:b.pFloat,key:m.v6key(b.s),drawn:[],next:i+1}))},...bs.map((b,i)=>({id:i+1,key:m.v6key(b.s),choice:null,edges:[]}))];
    const dag={version:'gas-finite-dag-v1',root:0,nodes};first={status:'provisional',kind:'provisional',noAnswer:true,solver:'答えなし（ターン終了だけを数え直し）',trials:first?.trials??[],extract:()=>dag,best:null};}
  if(stop())return early();
  const tx=Date.now()+Math.max(1000,Math.min(left()/2,Math.max(Math.floor(total*0.05),Math.floor(left()*0.4))));
  const raw=[...E.loopCandidates('none'),...E.loopOnlyCandidates().map(c=>({...c,loopOnly:true}))].sort((a,b)=>b.acc-a.acc).slice(0,opts.preK??3000);
  const cands=[];for(const c of raw){if(Date.now()>=tx)break;const g=E.loopGreedy(c.s);cands.push({...c,opt:g,est:c.acc+g});}
  cands.sort((a,b)=>b.est-a.est||b.opt-a.opt);const top=cands.slice(0,opts.topK??100);for(const c of top)c.used=c.loopOnly?c.opt:0;lap('candidates');
  let better=0;
  for(const c of top){if(Date.now()>=tx)break;const v=E.loopExact(c.s,Math.min(opts.perCandMs??2000,tx-Date.now()));if(v===null)continue;if(v>c.used){E.setLoopExact(c.key,E.loopDistExact(c.s));better++;}}
  lap('exact');
  const ovr=better;let e1;{const saved=better?E.loopOverrides?.():null;E.clearLoopExact();e1=first?.best||first?.noAnswer?evalPolicyOnLoop(m,m,first,{exactMs:first?.noAnswer?Math.max(1000,left()/2):Math.max(1000,Math.min(Math.floor(total*0.03),left()/2)),deadline:t0+total-Math.floor(total*0.01)}):{p:0,exactShare:1};
  lap('eval1');emit({phase:'数え直し',p:Math.max(e1.p,E.cfg.loop.dist!==false&&!E.cfg.loop.leftoverBudget?first?.best?.pNum??0:0),pMean:e1.pMean,exactShare:e1.exactShare,source:'1回目',stage:stageOf0(first),result:first});
  if(saved)for(const [k,v] of saved)E.setLoopExact(k,v);}
  let second=null,e2=null;if(stop())better=0;
  if(ovr&&better&&left()-Math.floor(total*0.05)<Math.max(3000,Math.floor(total*0.03))){better=0;E.clearLoopExact();}
  if(ovr&&better){second=solveAegis(m,{...O,maxMs:Math.max(1,left()-Math.floor(total*0.05))});e2=second?.best?evalPolicyOnLoop(m,m,second,{exactMs:Math.max(1,left()),deadline:t0+total}):{p:0,exactShare:1};}
  const distOn=E.cfg.loop.dist!==false&&!E.cfg.loop.leftoverBudget;
  const lift=(e,r)=>{const ps=r?.best?.pNum??0;if(e&&distOn&&ps>e.p){e.p=ps;e.fromSearch=true;}if(e&&e.pMean!=null&&e.p>e.pMean)e.pMean=e.p;return e;};lift(e1,first);if(e2)lift(e2,second);
  lap('second');const useSecond=e2&&(e2.p>e1.p||(e2.p===e1.p&&(e2.pMean??0)>(e1.pMean??0)));
  if(!useSecond&&ovr)E.clearLoopExact();
  const pick=useSecond?{r:second,e:e2,src:'比べ直し'}:{r:first,e:e1,src:'1回目'};
  const stageOf=r=>{if(!r||r.noAnswer)return null;if(r.kind==='optimal'||r.optimalityProven)return '厳密';const sv=r.solver??'';const m1=/層の上限 (\d+)/.exec(sv);return m1?+m1[1]:/Javelin/.test(sv)?'Javelin':sv?'厳密':null;};
  emit({phase:'終わり',p:pick.e.p,pMean:pick.e.pMean??pick.e.p,exactShare:pick.e.exactShare,source:pick.src,stage:stageOf(pick.r),result:pick.r});
  return {noAnswer:!!pick.r?.noAnswer,lowerBoundOnly:!pick.r?.noAnswer&&E.cfg.loop.trials.length>0&&pick.e.exactShare===0,p:pick.e.p,pMean:pick.e.pMean??pick.e.p,randomShare:pick.e.randomShare??0,exactShare:pick.e.exactShare,source:pick.src,stage:stageOf(pick.r),stageMax:(O.caps||[]).at(-1)??null,first:{p:e1.p,pMean:e1.pMean??e1.p,exactShare:e1.exactShare,solver:first?.solver,stage:stageOf(first),evalCut:e1.stats?.cut??0},second:second?{p:e2.p,pMean:e2.pMean??e2.p,exactShare:e2.exactShare,solver:second.solver,stage:stageOf(second),evalCut:e2.stats?.cut??0}:null,
    result:pick.r,model:m,candidates:raw.length,times,refined:top.length,better:ovr,notes:[...E.notes,...(E.loopExactHeavy?.()?['探す間のループの点を正確に数える時間か覚え書きが上限に達したので、途中から決まった順の値（下限）にしました（予算の15%、setup.loop.memoMax）']:[]),...(pick.r?.noAnswer?['時間が足りず、答えを出せた段がありません。何もしないでターンを終えた場合の達成率です。予算を伸ばしてください']:[]),...(!pick.r?.noAnswer&&E.cfg.loop.trials.length&&pick.e.exactShare===0?['数え直しで、ループの点を正確に数えられた終わり方がありません。達成率は決まった順の打ち方での下限で、届かないとは限りません（予算を伸ばすと上がることがあります）']:[])],ms:Date.now()-t0};
}

export function loopTabPlan(tab,opts={}){const m=tab.model,E=m.engine;const dag=tab.result?.extract?.();if(!dag)return null;
  let id=dag.root,s=m.root;const sol=[];let pend=null,planI=0;
  for(let step=0;step<200;step++){const n=dag.nodes[id];if(!n.choice)break;const bs=m.branches(s,n.choice);
    if(s.lpc&&n.choice.type==='loopPlan'){pend=s;planI=n.choice.i;}
    const e=n.edges.reduce((a,b)=>b.p>a.p?b:a);const b=bs.find(x=>x.index===e.index)??bs[e.index];sol.push({name:n.choice.name,p:e.p,score:b.s.score-s.score-(b.s.lsc||0)});s=b.s;id=e.next;if(s.done&&!s.lpc)break;}
  if(!s.done&&s.score<m.target){const b=E.transition(s,{type:'endTurn',name:'ターン終了'}).branches.reduce((a,x)=>x.p[0]/x.p[1]>a.p[0]/a.p[1]?x:a);sol.push({name:'ターン終了',p:b.p[0]/b.p[1],score:b.s.score-s.score-(b.s.lsc||0)});s=b.s;}
  const loop=pend&&planI>0?E.loopPlan(pend,{plan:planI}):s.done?E.loopPlan(s,{maxMs:opts.maxMs??10000}):null;if(loop&&loop.plan===undefined){loop.plan=0;loop.planKind='exact';}
  return {solitaire:sol,end:{score:s.score,solitaire:s.score-(s.lsc||0),loopBranch:s.lsc||0},loop,reachedGoal:s.score>=m.target};}
