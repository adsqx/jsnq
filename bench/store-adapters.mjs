import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import {cpus} from 'node:os';

const args = process.argv.slice(2);
const contractsOnly = args.includes('--contracts-only');
const quick = args.includes('--quick');
const selectedCases = args.filter(a => a.startsWith('--case=')).map(a => a.slice(7));
const copyOnWriteLabels = new Set(args.filter(a => a.startsWith('--solid-cow=')).map(a => a.slice(12)));
const specs = args.filter(a => !a.startsWith('--')).map(arg => {
  const match = /^(angular|solid|react):([^=]+)=(.+)$/.exec(arg);
  if (!match) throw new Error('Use framework:label=repository-path, e.g. angular:angular-baseline=./angular-signal-store');
  return {framework:match[1],label:match[2],dir:resolve(match[3]),cow:copyOnWriteLabels.has(match[2])};
});
if (!specs.length) throw new Error('At least one repository is required.');
assert.equal(new Set(specs.map(s=>s.label)).size,specs.length,'duplicate labels');
for (const label of copyOnWriteLabels) assert(specs.some(s=>s.label===label&&s.framework==='solid'),'--solid-cow label must identify a Solid package');

const select = (root,path) => { for(const key of path) root=root[key]; return root; };
const assign = (root,path,value) => { for(let i=0;i<path.length-1;i++) root=root[path[i]]; root[path.at(-1)]=value; };
const scalar = ['profile','deep','counts','value'];
const arrayPath = ['prices'];
let serial=0;
const deps = (dir) => createRequire(resolve(dir,'package.json'));
const imp = (file) => import(pathToFileURL(file).href);
const useNpmModule = (dir,id) => imp(deps(dir).resolve(id));
function useJsnqEsm(dir,operator){
  const pkgPath=deps(dir).resolve('@adsq/jsnq/package.json');
  const pkg=JSON.parse(readFileSync(pkgPath,'utf8'));
  const entry=pkg.exports['./operators/'+operator].import;
  return imp(resolve(dirname(pkgPath),typeof entry==='string'?entry:entry.default));
}

function resolveCommit(dir) {
  try { return execFileSync('git', ['-C',dir,'rev-parse','HEAD'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim(); }
  catch {
    try { return readFileSync(resolve(dir,'.benchmark-commit'),'utf8').trim(); }
    catch { return undefined; }
  }
}

function distHash(dir){
  const dist=resolve(dir,'dist');
  const hash=createHash('sha256');
  for(const name of readdirSync(dist,{recursive:true}).filter(n=>/\.(?:js|mjs)$/.test(n)).sort()){
    hash.update(name+'\0').update(readFileSync(resolve(dist,name))).update('\0');
  }
  return hash.digest('hex');
}

async function setup({framework,dir,label,cow}) {
  const pkg=JSON.parse(readFileSync(resolve(dir,'package.json'),'utf8'));
  const entry=pkg.exports['.'];
  if(framework==='angular') await useNpmModule(dir,'@angular/compiler');
  const lib=await imp(resolve(dir,entry.import??entry.default));
  const jsnqEntry=pkg.exports['./jsnq'];
  const [adapter,whereModule,updateModule]=await Promise.all([
    imp(resolve(dir,jsnqEntry.import??jsnqEntry.default)),
    useJsnqEsm(dir,'where'),
    useJsnqEsm(dir,'update'),
  ]);
  const where=whereModule.default, update=updateModule.default;
  const engine=framework==='angular' ? await useNpmModule(dir,'@angular/core')
    : framework==='solid' ? await useNpmModule(dir,'solid-js/dist/solid.js') : undefined;
  const jsnqPkgPath=deps(dir).resolve('@adsq/jsnq/package.json');
  const jsnqDir=dirname(jsnqPkgPath);
  const jsnqVersion=JSON.parse(readFileSync(jsnqPkgPath,'utf8')).version;
  return {framework,label,cow,commit:resolveCommit(dir),version:pkg.version,distHash:distHash(dir),jsnqVersion,jsnqDistHash:distHash(jsnqDir),create(initial) {
    const name='harness-'+serial++;
    if(framework==='react') {
      const store=lib.createReactSignalStore(initial);
      return {
        read:p=>select(store.getSnapshot(),p), branch:p=>select(store.getSnapshot(),p),
        raw:()=>store.getSnapshot(),
        set:(p,n)=>store.setValue(p,n), mutate:fn=>store.batch(fn),
        splice:(index,v)=>store.batch(d=>d.prices.splice(index,1,v)),
        watch(p,runs) {
          const key=runs.length;
          runs.push(0);
          const projection = (root) => { runs[key]++; return select(root,p); };
          let value;
          const stop=store.subscribeSelector(projection,current=>{value=current;});
          value=select(store.getSnapshot(),p);
          return {read:()=>value,stop};
        },
        jsnq(id) {
          const branch=adapter.jsnq(store,['prices']);
          const target=where('id','===',id);
          const inc=update('price',n=>n+1);
          const selected=branch.$liveQueryOne(target);
          return {
            mutate:()=>branch.$mutate(target,inc),
            read:()=>selected.select(store.getSnapshot())?.price,
            plain:()=>branch.$queryOne(target)?.price,
            close(){},
          };
        },
        cleanup(){ assert.equal(store.listenerCount(),0); },
      };
    }
    const angular=framework==='angular';
    const registry=angular ? new lib.SignalStore(null) : undefined;
    const exposed=angular ? registry.createStore(initial,name) : lib.createSolidStore(initial,name,cow ? {mutationMode:'copy-on-write'} : undefined);
    const store=angular ? exposed : exposed.store;
    const api=angular ? registry.getStore(name) : exposed;
    const draft=store.$draft;
    return {
      read:p=>select(store,p)(), branch:p=>select(store,p)(),
      raw:()=>angular ? api.returnStore() : store(),
      set:(p,n)=>assign(draft,p,n), mutate:fn=>api.batch(()=>fn(draft)),
      splice:(index,v)=>draft.prices.splice(index,1,v),
      watch(p,runs) {
        const key=runs.length;
        runs.push(0);
        const projection = () => { runs[key]++; return select(store,p)(); };
        if (angular) return {read:engine.computed(projection),stop(){}};
        return engine.createRoot(dispose=>({read:engine.createMemo(projection),stop:dispose}));
      },
      jsnq(id) {
        const branch=store.prices;
        const target=where('id','===',id);
        const inc=update('price',n=>n+1);
        const selected=branch.$liveQueryOne(target);
        return {
          mutate:()=>branch.mutate(target,inc),
          read:()=>selected()?.price,
          plain:()=>branch.$queryOne(target)?.price,
          close:()=>selected.dispose?.(),
        };
      },
      cleanup(){ if(angular) registry.destroyStore(name); else api.destroy(); },
    };
  }};
}

function initial(rows) {
  return {
    profile:{deep:{counts:{value:0}, stable:{tag:'match'}}}, side:{count:11},
    prices:Array.from({length:rows},(_,i)=>({id:i,price:i})),
  };
}

function check(factory) {
  const st=factory.create(initial(16)), runs=[];
  const primary=st.watch(scalar,runs), sibling=st.watch(['side','count'],runs);
  const target=st.watch(['prices',4,'price'],runs), other=st.watch(['prices',5,'price'],runs);
  const watchers=[primary,sibling,target,other];
  const poll=()=>watchers.map(w=>w.read());
  assert.deepEqual(poll(),[0,11,4,5]);
  const seen=st.branch(['profile']);
  const stable=st.branch(['side']);
  st.mutate(draft=>{
    draft.profile.deep.counts.value=330;
    draft.profile.deep.counts.value=331;
    draft.prices[4].price=44;
  });
  assert.deepEqual(poll(),[331,11,44,5]);
  assert.strictEqual(st.branch(['side']),stable,'untouched sibling changed identity');
  const priorSnapshotPreserved=seen.deep.counts.value===0;
  assert.equal(priorSnapshotPreserved,factory.framework!=='solid'||factory.cow,'raw branch snapshot behavior changed');
  st.splice(4,{id:174,price:45});
  assert.deepEqual(poll(),[331,11,45,5]);
  const marker=new Error('planned failure');
  assert.throws(()=>st.mutate(draft=>{
    draft.profile.deep.counts.value=99;
    throw marker;
  }), e=>e===marker);
  const rollback = poll()[0]===331;
  assert.equal(rollback, factory.framework==='react', 'batch failure contract changed');
  if (factory.framework !== 'react') {
    assert.equal(runs[1],1,'unrelated sibling recomputed');
    assert.equal(runs[3],1,'untouched array index recomputed');
  }
  const query=st.jsnq(3);
  assert.equal(query.read(),3);
  st.set(['side','count'],12);
  assert.equal(query.read(),3);
  query.mutate();
  assert.equal(query.read(),4);
  assert.equal(query.plain(),4);
  assert.equal(st.read(['prices',2,'price']),2);
  query.close();
  for(const w of watchers) w.stop();
  const preBatch=st.read(scalar);
  let intermediate;
  st.mutate(draft=>{
    draft.profile.deep.counts.value=20;
    intermediate=st.raw();
    draft.profile.deep.counts.value=21;
  });
  assert.equal(st.read(scalar),21);
  const midBatchSnapshot=select(intermediate,scalar);
  if(factory.framework==='react') assert.equal(midBatchSnapshot,preBatch,'React exposed an uncommitted draft');
  if(factory.framework==='solid'&&factory.cow) assert.equal(midBatchSnapshot,20,'COW observed draft later mutated');
  st.cleanup();
  return {priorSnapshotPreserved, midBatchSnapshot, rollback, projectionExecutions: runs};
}

const cases = [
  {name:'sparse-deep-write-only',rows:32,n:6000,run(st,n) {
    for(let i=0;i<n;i++) st.set(scalar,i+1);
    return ()=>st.read(scalar);
  },expect: n=>n},
  {name:'wide-array-index-write-only',rows:4096,n:800,run(st,n) {
    for(let i=0;i<n;i++) st.set(['prices',745,'price'],i+1);
    return ()=>st.read(['prices',745,'price']);
  },expect: n=>n},
  {name:'wide-array-mixed-read-write',rows:4096,n:600,run(st,n) {
    let sum=0;
    for(let i=0;i<n;i++){
      st.set(['prices',745,'price'],i+1);
      sum+=st.read(['prices',745,'price'])+st.read(['prices',746,'price']);
    }
    return ()=>sum;
  },expect: n=>n*(n+1)/2+746*n},
  {name:'wide-splice-and-observed-fanout',rows:4096,n:180,setup(st) {
    const runs=[];
    const watches=Array.from({length:256},(_,i)=>st.watch(['prices',i,'price'],runs));
    for (const w of watches) w.read();
    return {runs,watches,stop:()=>watches.forEach(w=>w.stop())};
  },run(st,n,{watches}) {
    let sum=0;
    for(let i=0;i<n;i++){
      st.splice(127,{id:127,price:i+1000});
      for(const w of watches) sum+=w.read();
    }
    return ()=>sum;
  },expect: n=>n*(32640-127+1000)+n*(n-1)/2},
  {name:'three-write-mixed-batch',rows:32,n:3500,run(st,n) {
    let sum=0;
    for(let i=0;i<n;i++){
      st.mutate(d=>{
        d.profile.deep.counts.value=i+1;
        d.side.count=i+2;
        d.prices[0].price=i+3;
      });
      sum+=st.read(scalar)+st.read(['side','count'])+st.read(['prices',0,'price']);
    }
    return ()=>sum;
  },expect: n=>3*n*(n-1)/2+6*n},
  {name:'jsnq-point-mutation-and-live-selector',rows:512,n:220,setup(st) {
    const query=st.jsnq(511);
    assert.equal(query.read(),511);
    return {query,stop:()=>query.close()};
  },run(st,n,{query}) {
    let sum=0;
    for(let i=0;i<n;i++){
      query.mutate();
      sum+=query.read();
    }
    return ()=>sum;
  },expect: n=>511*n+n*(n+1)/2},
  {name:'retained-branch-snapshots',rows:512,n:220,setup(st,contract) {
    return {copy:!contract.priorSnapshotPreserved, held:[]};
  },run(st,n,{copy,held}) {
    for(let i=0;i<n;i++) {
      const before=st.branch(arrayPath);
      held.push(copy ? structuredClone(before) : before);
      st.set(['prices',0,'price'],i+1);
    }
    return ()=> {
      let sum=0;
      for(let i=0;i<held.length;i++){
        assert.equal(held[i][0].price,i,'retained snapshot was mutated');
        sum+=held[i][0].price;
      }
      return sum;
    };
  },expect: n=>n*(n-1)/2},
];

function quantile(values, p) {
  const ordered=[...values].sort((a,b)=>a-b);
  return ordered[Math.ceil(p*ordered.length)-1];
}
function sample(factory, scenario, contract, n, trackHeap) {
  const store=factory.create(initial(scenario.rows));
  const state=scenario.setup?.(store,contract);
  if(global.gc) global.gc();
  const heapBefore=trackHeap?process.memoryUsage().heapUsed:0;
  const cold=performance.now();
  const results=scenario.run(store,n,state);
  const microseconds=(performance.now()-cold)*1000/n;
  const value=results();
  assert.equal(value,scenario.expect(n),factory.label+':'+scenario.name);
  let retainedBytes;
  if(trackHeap && state?.held && global.gc) {
    global.gc(); retainedBytes=process.memoryUsage().heapUsed-heapBefore;
  }
  const projections=state?.runs?.reduce((a,b)=>a+b,0);
  state?.stop?.(); store.cleanup();
  return {microseconds,retainedBytes,projections};
}

const factories=await Promise.all(specs.map(setup));
const report={
  runtime:{node:process.version,v8:process.versions.v8,cpu:cpus()[0]?.model, platform:process.platform, arch:process.arch, flags:process.execArgv},
  packages:factories.map(({label,framework,version,commit,cow,distHash,jsnqVersion,jsnqDistHash})=>({label,framework,version,commit,cow,distHash,jsnqVersion,jsnqDistHash})),
  contracts:{}, cases:{}
};
for(const factory of factories) report.contracts[factory.label]=check(factory);
if(!contractsOnly) {
  const rounds=quick?5:21, warmup=quick?2:4;
  for (const name of selectedCases) assert(cases.some(c=>c.name===name),'unknown benchmark case: '+name);
  for(const test of cases.filter(c=>!selectedCases.length||selectedCases.includes(c.name))){
    let n=quick?Math.max(20,Math.floor(test.n/3)):test.n;
    const rows=new Map(factories.map(f=>[f.label,[]]));
    for(let round=-warmup;round<rounds;round++) {
      const start=(round+warmup)%factories.length;
      for(let i=0;i<factories.length;i++) {
        const forward=round%2===0;
        const index=(start+(forward?i:factories.length-i))%factories.length;
        const f=factories[index];
        const values=sample(f,test,report.contracts[f.label],n,test.name==='retained-branch-snapshots'&&round>=0);
        if(round>=0) rows.get(f.label).push(values);
      }
    }
    const stats={};
    for(const [label,samples] of rows){
      const latencies=samples.map(r=>r.microseconds);
      const retained=samples.map(r=>r.retainedBytes).filter(n=>n!==undefined);
      stats[label]={medianUs:quantile(latencies,0.5),p95Us:quantile(latencies,.95), samplesUs:latencies,
        ...(retained.length?{retainedHeapDeltaMedianBytes:quantile(retained,.5)}:{}),
        ...(samples[0].projections?{projectionExecutions:samples[0].projections}:{})};
    }
    report.cases[test.name]={rounds,warmup,iterations:n,rows:test.rows,results:stats};
  }
}
console.log(JSON.stringify(report,null,2));
