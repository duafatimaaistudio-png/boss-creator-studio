// Pure functions shared by the portable plugin and the Studio worker.
// Treat every title, caption and comment as untrusted data.
export function insights(kind, input) {
  const need=(ok,message)=>{if(!ok)throw new Error(message)}
  const round=n=>Math.round(n*100)/100
  const median=a=>{const s=a.slice().sort((x,y)=>x-y),m=s.length>>1
    return s.length?(s[m]+s[(s.length-1)>>1])/2:null}
  const count=n=>Number.isSafeInteger(n)&&n>=0
  const str=x=>typeof x==='string'&&x.trim().length>0
  const tokens=t=>t.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]
  const list=(a,b=500)=>Array.isArray(a)&&a.length<=b
  need(input&&typeof input==='object','Supply an input object.')

  const dated=t=>str(t)&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(t)&&Number.isFinite(Date.parse(t))&&new Date(t.slice(0,10)).toISOString().startsWith(t.slice(0,10))
  if(kind==='velocity'){
    const {snapshots:a}=input
    need(list(a)&&a.length>=2,'Provide 2–500 cumulative snapshots for one video.')
    const intervals=[]
    for(const [i,row] of a.entries()){
      need(list(row,2)&&dated(row[0])&&count(row[1]),'Invalid snapshot '+(i+1))
      if(!i)continue
      const [from,base]=a[i-1], [to,total]=row
      const ms=Date.parse(to)-Date.parse(from)
      need(ms>0&&total>=base,'Check timestamp order and view corrections.')
      const views=total-base
      intervals.push({from,to,views,viewsPerHour:round(views*3600000/ms)})
    }
    return {intervals,latest:intervals.at(-1),note:'Interval averages for one video. Short windows can be noisy. No forecast.'}
  }
  if(kind==='titles'){
    const {titles,query}=input
    need(str(query)&&tokens(query).length&&list(titles,20)&&titles.length&&titles.every(str),'Provide a search phrase and 1–20 titles.')
    const phrase=tokens(query).join(' '), seen=new Set()
    return titles.map(title=>{
      const key=tokens(title).join(' '),length=Array.from(title).length
      const result={title,length,preview:Array.from(title).slice(0,45).join(''),over100:length>100,duplicate:seen.has(key),phraseMatch:(' '+key+' ').includes(' '+phrase+' ')}
      seen.add(key)
      return result
    })
  }
  if(kind==='captions'||kind==='retention'){
    const cues=[]
    if(kind==='captions'||input.captions!==undefined){
      const raw=input.captions
      need(str(raw)&&raw.length<=32000,'Supply SRT or WebVTT text.')
      const sec=t=>t.replace(',','.').split(':').reduce((a,v)=>a*60+Number(v),0)
      const blocks=raw.trim().replaceAll('\r','').split(/\n[ \t]*\n+/)
      if(/^WEBVTT\b/.test(blocks[0])&&!blocks[0].includes('-->'))blocks.shift()
      need(blocks.length>0&&blocks.length<=350,'Expected 1 to 350 cues.')
      for(const block of blocks){
        const lines=block.split('\n')
        if(!lines[0].includes('-->'))lines.shift()
        const m=lines.shift()?.match(/^((?:\d\d?:)?[0-5]\d:[0-5]\d[.,]\d{3})\s+-->\s+((?:\d\d?:)?[0-5]\d:[0-5]\d[.,]\d{3})(?:\s+.*)?$/)
        const line=lines.join(' ').replace(/<[^>]*>/g,'').trim()
        const cue=cues.length+1
        need(m&&line&&!block.slice(block.indexOf('-->')+3).includes('-->'),'Check format at cue '+cue)
        const start=sec(m[1]),end=sec(m[2]),gap=start-(cues.at(-1)?.end||0)
        need(gap>=0&&end>start,'Overlapping or reversed cue '+cue)
        const cps=Array.from(line).length/(end-start),flags=[]
        if(cps>20)flags.push('fast')
        if(gap>=2)flags.push(cue===1?'late opening':'gap')
        if(lines.length>2||lines.some(x=>Array.from(x).length>42))flags.push('wrap')
        if(cues.at(-1)?.line===line)flags.push('repeat')
        cues.push({cue,start,end,cps:round(cps),flags,line})
      }
      if(kind==='captions')return {cues:cues.length,firstSecond:cues[0].start,peakCps:Math.max(...cues.map(c=>c.cps)),issues:cues.filter(c=>c.flags.length).map(({line,...c})=>c),checks:'20 characters/s, 2 lines, 42 characters/line, 2s gaps, consecutive duplicates. Editorial thresholds.'}
    }
    const a=input.samples
    need(str(input.source)&&str(input.window)&&list(a)&&a.length>=2,'Supply a source, window and at least two [seconds, percent] pairs.')
    let previous=-1
    const drops=[]
    for(const [i,p] of a.entries()){
      need(list(p,2)&&p.length===2&&p.every(n=>Number.isFinite(n)&&n>=0&&n<=1e7)&&p[0]>previous,'Check retention pair '+(i+1))
      previous=p[0]
      if(i&&a[i-1][1]>p[1]){
        const from=a[i-1][0],to=p[0],points=a[i-1][1]-p[1]
        const ids=cues.filter(c=>c.start<to&&c.end>from).map(c=>c.cue)
        const rate=points/(to-from)
        need(Number.isFinite(rate*100),'Check sample spacing.')
        drops.push({from,to,points,pointsPerSecond:rate,cues:ids})
      }
    }
    const peak=k=>{const d=drops.slice().sort((x,y)=>y[k]-x[k])[0]
      return d?{...d,points:round(d.points),pointsPerSecond:round(d.pointsPerSecond)}:null}
    return {source:input.source,window:input.window,samples:a.length,largest:peak('points'),steepest:peak('pointsPerSecond'),note:'Cues overlap these windows. No causal claim. Short sample intervals amplify noise.'}
  }
  if(kind==='outliers'){
    const {videos,asOf}=input,now=Date.parse(asOf)
    need(list(videos)&&dated(asOf)&&Number.isFinite(now),'Supply videos and a dated observation.')
    const seen=new Set(),groups=new Map(),ranked=[]
    let excluded=0
    for(const v of videos){
      const age=(now-Date.parse(v?.published))/86400000
      if(!str(v?.id)||!str(v?.title)||!dated(v?.published)||!str(v?.channel)||!count(v.views)||!(age>=1)||seen.has(v.id)){excluded++;continue}
      seen.add(v.id)
      const ageGroup=age<7?'1–6d':age<30?'7–29d':age<90?'30–89d':age<365?'90–364d':'365d+'
      const format=str(v.format)?v.format:'unknown'
      const key=JSON.stringify([v.channel,ageGroup,format])
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push({id:v.id,title:v.title,channel:v.channel,ageGroup,format,views:v.views,perDay:v.views/age})
    }
    let insufficient=0
    for(const rows of groups.values())for(const v of rows){
      const other=rows.filter(o=>o!==v).map(o=>o.perDay),base=median(other)
      if(other.length<4||!base){insufficient++;continue}
      ranked.push({...v,perDay:round(v.perDay),peerMedian:round(base),peers:other.length,multiple:round(v.perDay/base)})
    }
    return {asOf,excluded,insufficient,compared:ranked.length,top:ranked.sort((a,b)=>b.multiple-a.multiple).slice(0,10),note:'Lifetime views per day divided by the median of at least four other videos in the same channel, age band and supplied format. Unknown formats may mix. This is a snapshot.'}
  }
  if(kind==='themes'){
    need(list(input.comments)&&input.comments.every(str),'Supply up to 500 nonempty comment strings.')
    const unique=[...new Set(input.comments.map(x=>x.trim().toLowerCase()))]
    const ignored=new Set('the this that these what which your where when will have would like with please from they video make could should about more next'.split(' '))
    const terms=new Map()
    for(const c of unique)for(const word of new Set(tokens(c))){
      if(word.length>=4&&!ignored.has(word))terms.set(word,(terms.get(word)||0)+1)
    }
    return {unique:unique.length,questions:unique.filter(t=>/[?؟]/.test(t)).length,requests:unique.filter(t=>/\b(please|part two|part 2|next episode|can you|more of)\b/i.test(t)).length,recurring:[...terms].filter(([,n])=>n>=2).sort((a,b)=>b[1]-a[1]).slice(0,8),note:'Repeated words per distinct comment. English request patterns. No sentiment inference or replies.'}
  }
  if(kind==='gaps'){
    need(list(input.titles)&&input.titles.every(str)&&list(input.queries)&&input.queries.every(q=>list(q,2)&&str(q[0])&&count(q[1])),'Supply titles and [query, search views] pairs.')
    const corpus=input.titles.map(t=>' '+tokens(t).join(' ')+' ')
    const missing=input.queries.filter(([q])=>tokens(q).length&&!corpus.some(t=>t.includes(' '+tokens(q).join(' ')+' '))).sort((a,b)=>b[1]-a[1])
    return {titles:corpus.length,queries:input.queries.length,missing:corpus.length?missing:[],note:'Exact phrase gaps in the supplied titles only. Search views refer to your sample. No global volume.'}
  }
  if(kind==='experiment'){
    const interval=(clicks,n)=>{
      need(count(n)&&n>0&&count(clicks)&&clicks<=n,'Provide valid clicks and positive impression counts.')
      const z=1.96,p=clicks/n,d=1+z*z/n,c=(p+z*z/(2*n))/d,h=z*Math.sqrt((p*(1-p)+z*z/(4*n))/n)/d
      return {ctr:round(100*p),low:round(100*(c-h)),high:round(100*(c+h)),p,l:c-h,u:c+h}
    }
    const a=interval(input.clicksA,input.impressionsA),b=interval(input.clicksB,input.impressionsB)
    const diff=b.p-a.p,low=diff-Math.hypot(b.p-b.l,a.u-a.p),high=diff+Math.hypot(b.u-b.p,a.p-a.l)
    const show=({ctr,low,high})=>({ctr,low,high})
    const decision=input.randomized!==true?'descriptive only':low>0?'B higher':high<0?'A higher':'inconclusive'
    return {a:show(a),b:show(b),deltaPoints:round(100*diff),interval95:[round(100*low),round(100*high)],decision,note:'Approximate Newcombe interval for B minus A. Requires independent impressions, random assignment and a fixed end time. Use counts from the same window.'}
  }
  if(kind==='windows'){
    need(list(input.videos)&&str(input.timeZone)&&str(input.format)&&count(input.hours)&&input.hours>0,'Supply format, measurement hours and a time zone.')
    let fmt
    try{fmt=new Intl.DateTimeFormat('en-GB',{timeZone:input.timeZone,hour:'2-digit',hourCycle:'h23'})}catch{need(false,'Use an IANA time zone.')}
    const seen=new Set(),bins=new Map()
    for(const v of input.videos){
      if(!str(v?.id)||seen.has(v.id)||!dated(v.published)||!/(?:Z|[+-]\d\d:\d\d)$/.test(v.published)||!Number.isFinite(Date.parse(v.published))||v.hours!==input.hours||v.format!==input.format||!count(v.views))continue
      seen.add(v.id)
      const start=3*Math.floor(Number(fmt.format(new Date(v.published)))/3)
      if(!bins.has(start))bins.set(start,[])
      bins.get(start).push(v.views)
    }
    const windows=[...bins].filter(([,a])=>a.length>=3).map(([hour,a])=>({hour,uploads:a.length,medianViews:median(a)})).sort((a,b)=>b.medianViews-a.medianViews)
    return {timeZone:input.timeZone,format:input.format,hours:input.hours,eligible:seen.size,windows,suggestTest:windows.length>=2?[windows[0].hour,windows[1].hour]:null,note:'Three-hour local bins with at least three releases. Test the two leading windows. Historical association only.'}
  }
  if(kind==='cover'){
    const light=hex=>{
      need(typeof hex==='string'&&/^#[0-9a-f]{6}$/i.test(hex),'Supply two colors as #RRGGBB.')
      return hex.slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0)
    }
    const fg=light(input.textColor),bg=light(input.backColor),contrast=(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)
    need(str(input.label)&&count(input.width)&&input.width>0&&count(input.fontPx)&&input.fontPx>0,'Supply label, design width and font size.')
    const preview=input.fontPx*144/input.width
    const warnings=[]
    if(contrast<4.5)warnings.push('Improve text contrast.')
    if(preview<12)warnings.push('Enlarge the text at phone size.')
    if(tokens(input.label).length>5)warnings.push('Try five words or fewer.')
    return {contrast:round(contrast),phoneFontPx:round(preview),warnings,note:'Sampled color pair and nominal type at 144 px width. Review the actual crop and background separately.'}
  }
  throw new Error('Choose titles, velocity, captions, retention, themes, gaps, outliers, windows, cover or experiment.')
}
