// ── XP, levels & ranks ────────────────────────────────────────────────────────
// Everything here is *derived* from logged sessions — no XP total is stored or
// synced. That means XP is identical on every device, needs no schema change,
// survives a reinstall, and can never drift from the history it's built from.
// Every rule only looks backwards in time (a session's XP depends on it and
// earlier sessions only), so your level never drops unless you delete a workout.

const XP_RULES={
  workout:50,          // first finished session on a given date
  perSet:3,            // per working set (warm-ups don't count)
  maxSetXP:90,         // per session — 30 sets; junk volume doesn't farm XP
  perCardioMin:1,      // timed work (runs, rows, mobility…)
  maxCardioXP:60,
  pr:25,               // beat your previous best weight on an exercise
  bonusWorkout:BONUS_XP,
  hatTrick:75,         // 3rd training day in a Mon–Sun week
  beastWeek:75,        // 5th training day in a Mon–Sun week
  streakPerWeek:5,     // per session, for each straight week trained before this one
  maxStreak:50,
};

// XP needed to go from level L to L+1 — the strengthOS spec curve (§6.1):
// 200 × (L+1), so Level 1→2 is 400 XP and Level 14→15 is 3,000.
function xpToNextLevel(level){ return 200*(level+1) }

// Titles by level band (spec §6.1). `color` tints the title on the level card.
const XP_RANKS=[
  {min:1, name:'Rookie',            color:'var(--so-muted)'},
  {min:5, name:'Bronze Mover',      color:'#E8B07A'},
  {min:10,name:'Iron Striker',      color:'var(--so-text)'},
  {min:15,name:'Steel Sprinter',    color:'var(--so-info)'},
  {min:20,name:'Titanium Titan',    color:'var(--so-purple)'},
  {min:30,name:'strengthOS Legend', color:'var(--so-gold)'},
];
function rankForLevel(level){ return [...XP_RANKS].reverse().find(r=>level>=r.min)||XP_RANKS[0] }
function nextRankAfter(level){ return XP_RANKS.find(r=>r.min>level)||null }

function levelInfo(totalXP){
  const total=Math.max(0,Math.floor(totalXP||0));
  let level=1, rem=total;
  while(rem>=xpToNextLevel(level)){ rem-=xpToNextLevel(level); level++; }
  const need=xpToNextLevel(level);
  const nextRank=nextRankAfter(level);
  // XP from here to the first level of the next title band.
  let toNextRank=null;
  if(nextRank){ toNextRank=need-rem; for(let l=level+1;l<nextRank.min;l++) toNextRank+=xpToNextLevel(l); }
  return {level,into:rem,need,pct:rem/need,total,rank:rankForLevel(level),nextRank,toNextRank};
}

function _xpWeekKey(date){
  const d=new Date(date+'T00:00:00');
  d.setDate(d.getDate()-((d.getDay()+6)%7)); // back to Monday
  return localDateStr(d);
}
function _xpPrevWeekKey(wk){ const d=new Date(wk+'T00:00:00'); d.setDate(d.getDate()-7); return localDateStr(d); }

// Walks every session oldest → newest and returns per-session XP breakdowns
// plus the running total. `byId[id].items` is the itemised list shown on the
// completion screen, so what you're told you earned is exactly what's counted.
function computeXPLedger(sessions){
  const R=XP_RULES;
  const sorted=(sessions||[]).filter(s=>s&&s.date&&Array.isArray(s.exercises))
    .slice().sort((a,b)=>String(a.date).localeCompare(String(b.date))||(Number(a.id)||0)-(Number(b.id)||0));
  const best={}, datesSeen=new Set(), weekDates={}, weeksTrained=new Set();
  const byId={}, list=[];
  let total=0;
  for(const s of sorted){
    let sets=0, mins=0;
    const prs=[];
    for(const ex of s.exercises){
      const exSets=Array.isArray(ex.sets)?ex.sets:[];
      if(isCardioExercise(ex.name)){
        const c=exSets[0];
        if(c&&isSetDone(c)){ sets++; mins+=parseFloat(c.duration)||0; }
        continue;
      }
      const working=exSets.filter(isWorkingSet);
      sets+=working.length;
      if(!working.length) continue;
      const key=canonicalExerciseName(ex.name);
      const top=Math.max(...working.map(x=>parseFloat(x.weight)||0));
      if(top>0&&best[key]>0&&top>best[key]) prs.push({name:ex.name,weight:top});
      if(top>(best[key]||0)) best[key]=top;
    }
    if(sets===0) continue; // nothing actually logged → no XP (and no PR baseline change above)

    const items=[];
    const firstToday=!datesSeen.has(s.date);
    datesSeen.add(s.date);
    if(firstToday) items.push({label:'Workout complete',xp:R.workout});
    items.push({label:`${sets} set${sets!==1?'s':''} logged`,xp:Math.min(sets*R.perSet,R.maxSetXP)});
    if(mins>0) items.push({label:`${Math.round(mins)} min of cardio`,xp:Math.min(Math.round(mins*R.perCardioMin),R.maxCardioXP)});
    prs.forEach(p=>items.push({label:`PR — ${p.name}`,xp:R.pr,pr:true}));
    if(firstToday&&isBonusDayIdx(s.dayIdx)) items.push({label:'Bonus workout',xp:R.bonusWorkout});

    const wk=_xpWeekKey(s.date);
    const wd=weekDates[wk]||(weekDates[wk]=new Set());
    const before=wd.size; wd.add(s.date);
    if(before<3&&wd.size>=3) items.push({label:'Hat-trick week (3 days)',xp:R.hatTrick});
    if(before<5&&wd.size>=5) items.push({label:'Beast week (5 days)',xp:R.beastWeek});
    if(firstToday){
      let streak=0;
      for(let k=_xpPrevWeekKey(wk);weeksTrained.has(k);k=_xpPrevWeekKey(k)) streak++;
      if(streak>0) items.push({label:`${streak+1}-week streak`,xp:Math.min(streak*R.streakPerWeek,R.maxStreak)});
    }
    weeksTrained.add(wk);

    const xp=items.reduce((a,i)=>a+i.xp,0);
    total+=xp;
    const entry={id:s.id,date:s.date,dayIdx:s.dayIdx,xp,items,totalAfter:total};
    byId[s.id]=entry; list.push(entry);
  }
  return {total,byId,list};
}

function getTotalXP(){ return computeXPLedger(loadSessions()).total }

// Historically the header badge; XP now shows on the Home level card. Kept
// under this name because the workout screens call it whenever XP changes.
function renderXPBadge(){
  if(typeof renderHome==='function'&&typeof currentView==='function'&&currentView()==='home') renderHome();
}

// Level card — the big "LVL 14 · Iron Striker" card on Home (and Progress).
function renderLevelCard(info,{weekXP}={}){
  info=info||levelInfo(getTotalXP());
  const next=info.nextRank
    ?`${info.toNextRank.toLocaleString()} XP to <strong>${escapeHtml(info.nextRank.name)}</strong>`
    :'Top title reached';
  return `<div class="level-card">
    <div class="level-card-top">
      <div class="level-badge" aria-label="Level ${info.level}"><span>LVL</span><strong>${info.level}</strong></div>
      <div class="level-card-text">
        <div class="level-title">${escapeHtml(info.rank.name)}</div>
        <div class="level-next">${next}</div>
      </div>
    </div>
    <div class="xp-track xp-track-lg" role="progressbar" aria-label="XP to level ${info.level+1}" aria-valuemin="0" aria-valuemax="${info.need}" aria-valuenow="${info.into}">
      <div class="xp-fill" style="width:${Math.round(info.pct*100)}%"></div>
    </div>
    <div class="level-card-foot">
      <span>${info.into.toLocaleString()} / ${info.need.toLocaleString()} XP</span>
      ${weekXP?`<span class="level-card-week">+${weekXP.toLocaleString()} XP this week</span>`:''}
    </div>
  </div>`;
}

// ── Live XP for the workout in progress ──────────────────────────────────────
// Scores the current draft as if it were saved now, against every *other*
// session — the same calculation the completion screen will use.
function draftSessionXP(draft){
  if(!draft) return null;
  const id=draft.savedSessionId!=null?draft.savedSessionId:'__draft__';
  const others=loadSessions().filter(s=>s.id!==draft.savedSessionId);
  const ledger=computeXPLedger([...others,{...draft,id}]);
  return ledger.byId[id]||{xp:0,items:[]};
}

// Floating "+N XP" that rises off whatever you just touched.
function xpFloat(anchor,text,cls){
  if(!anchor||!anchor.getBoundingClientRect) return;
  const r=anchor.getBoundingClientRect();
  if(!r.width&&!r.height) return;
  const f=document.createElement('div');
  f.className='xp-float'+(cls?' '+cls:'');
  f.textContent=text;
  f.style.left=(r.left+r.width/2)+'px';
  f.style.top=(r.top)+'px';
  document.body.appendChild(f);
  setTimeout(()=>f.remove(),1100);
}

// ── Completion-screen XP block ───────────────────────────────────────────────
// Remembers whether this finish levelled you up; animateCompletionXP() then
// shows the full-screen Level Up over the summary.
let _pendingLevelUp=null;
function renderCompletionXP(session){
  const all=loadSessions();
  const after=computeXPLedger(all);
  const beforeTotal=computeXPLedger(all.filter(s=>s.id!==session.id)).total;
  const mine=after.byId[session.id];
  _pendingLevelUp=null;
  if(!mine) return '';
  const b=levelInfo(beforeTotal), a=levelInfo(after.total);
  const leveled=a.level>b.level;
  if(leveled) _pendingLevelUp={before:b,after:a,entry:mine,session};
  const items=mine.items.map(i=>`<div class="xp-item${i.pr?' xp-item-pr':''}"><span>${escapeHtml(i.label)}</span><span>+${i.xp}</span></div>`).join('');
  return `<div class="xp-complete${leveled?' xp-leveled':''}">
    <div class="xp-gain">+${mine.xp} XP</div>
    <div class="xp-items">${items}</div>
    <div class="xp-level-row">
      <span>Lv ${a.level}</span>
      <div class="xp-track"><div class="xp-fill" data-from="${leveled?0:Math.round(b.pct*100)}" data-to="${Math.round(a.pct*100)}" style="width:${leveled?0:Math.round(b.pct*100)}%"></div></div>
      <span>Lv ${a.level+1}</span>
    </div>
    <div class="xp-level-sub">${a.into.toLocaleString()} / ${a.need.toLocaleString()} XP</div>
  </div>`;
}
// Called once the completion modal is on screen, so the bar visibly fills.
function animateCompletionXP(){
  const fill=document.querySelector('#completion-content .xp-fill');
  if(fill) requestAnimationFrame(()=>requestAnimationFrame(()=>{ fill.style.width=fill.dataset.to+'%'; }));
  if(_pendingLevelUp){ const l=_pendingLevelUp; _pendingLevelUp=null; showLevelUp(l); }
}

// ── Level Up (full screen) ────────────────────────────────────────────────────
// Shown over the completion summary when a finish crosses a level. "Keep
// going" closes it and leaves the summary (XP breakdown, mood) underneath.
const _CONFETTI=[['#FF8A5B',12,9,'r'],['#FFD23F',73,5,'p'],['#5B8CFF',82,12,'c'],['#5BE0B3',7,21,'p'],
                 ['#B794FF',21,30,'c'],['#C6F432',85,32,'r'],['#FF8A5B',90,58,'c'],['#5B8CFF',4,62,'r']];
function showLevelUp({before,after,entry,session}){
  closeLevelUp();
  const newTitle=after.rank.name!==before.rank.name;
  const day=session?getActiveDay(session.dayIdx):null;
  const reason=day&&day.name
    ?`You finished ${escapeHtml(day.name)} and earned ${entry.xp.toLocaleString()} XP.`
    :`You earned ${entry.xp.toLocaleString()} XP.`;
  const levels=after.level-before.level;
  const tiles=[];
  if(newTitle) tiles.push(['award','gold',`New title: ${escapeHtml(after.rank.name)}`]);
  if(levels>1) tiles.push(['zap','accent',`+${levels} levels at once`]);
  const prs=entry.items.filter(i=>i.pr).length;
  if(prs) tiles.push(['trophy','rival',`${prs} new PR${prs>1?'s':''}`]);
  const nextUp=after.nextRank
    ?`<div class="lu-next">Next title: <strong>${escapeHtml(after.nextRank.name)}</strong> at Lv ${after.nextRank.min} · ${after.toNextRank.toLocaleString()} XP to go</div>`:'';
  const breakdown=entry.items.slice(0,2).map(i=>`${escapeHtml(i.label.replace(/ logged$/,''))} +${i.xp}`).join(' · ');
  const el=document.createElement('div');
  el.id='levelup';
  el.setAttribute('role','dialog'); el.setAttribute('aria-modal','true'); el.setAttribute('aria-labelledby','lu-title');
  el.innerHTML=`<div class="lu-inner">
    <div class="lu-confetti" aria-hidden="true">${_CONFETTI.map(([c,x,y,sh],i)=>`<i class="lu-bit lu-${sh}" style="--c:${c};left:${x}%;top:${y}%;animation-delay:${i*90}ms"></i>`).join('')}</div>
    <div class="lu-kicker"><span class="lu-word">strength<b>OS</b></span> · <span class="lu-up">LEVEL UP</span></div>
    <div class="lu-badge-wrap"><div class="lu-ring" aria-hidden="true"></div>
      <div class="lu-badge"><span>LVL</span><strong>${after.level}</strong></div></div>
    <h2 class="lu-title" id="lu-title">${escapeHtml(after.rank.name)}</h2>
    <p class="lu-reason">${reason}</p>
    ${tiles.length?`<div class="section-label">Unlocked</div><div class="lu-tiles">${tiles.map(([ic,tone,txt])=>`<div class="lu-tile"><span class="icon-tile tone-${tone}">${icon(ic,{size:22})}</span><span>${txt}</span></div>`).join('')}</div>`:''}
    ${nextUp}
    <div class="lu-sum"><span>${breakdown}</span><strong>+${entry.xp.toLocaleString()} XP</strong></div>
    <div class="lu-actions">
      <button class="cta" type="button" onclick="shareLevelUp(${after.level},'${escapeJsAttr(after.rank.name)}')">${icon('share',{size:20})} Brag to friends</button>
      <button class="cta cta-ghost" type="button" onclick="closeLevelUp()">Keep going</button>
    </div>
  </div>`;
  document.body.appendChild(el);
  document.body.classList.add('no-scroll');
  if(navigator.vibrate) navigator.vibrate([30,40,30,40,60]);
  // preventScroll: focusing the bottom button must not scroll the celebration off the top.
  setTimeout(()=>{ const b=el.querySelector('.cta-ghost'); if(b) b.focus({preventScroll:true}); el.scrollTop=0; },50);
  el.addEventListener('keydown',e=>{ if(e.key==='Escape') closeLevelUp(); });
}
function closeLevelUp(){
  const el=document.getElementById('levelup'); if(!el) return;
  el.remove(); document.body.classList.remove('no-scroll');
}
async function shareLevelUp(level,title){
  const text=`Just hit Level ${level} — ${title} — on strengthOS 💪`;
  try{
    if(navigator.share){ await navigator.share({title:'strengthOS',text,url:location.origin}); return; }
    await navigator.clipboard.writeText(text+' '+location.origin);
    toast('Copied — paste it anywhere to brag');
  }catch(e){ if(e&&e.name!=='AbortError') toast('Couldn\u2019t share right now'); }
}

// Small transient message at the bottom of the screen.
function toast(msg){
  let t=document.getElementById('toast');
  if(!t){ t=document.createElement('div'); t.id='toast'; t.setAttribute('role','status'); document.body.appendChild(t); }
  t.textContent=msg; t.classList.add('show');
  clearTimeout(t._h); t._h=setTimeout(()=>t.classList.remove('show'),2200);
}

// ── Progress-tab XP card ─────────────────────────────────────────────────────
function renderXPCard(){
  const ledger=computeXPLedger(loadSessions());
  const info=levelInfo(ledger.total);
  const recent=ledger.list.slice(-5).reverse().map(e=>{
    const day=getActiveDay(e.dayIdx)||{name:e.dayIdx===REST_DAY?'Rest-day session':'Workout'};
    return `<div class="xp-recent-row"><span class="xp-recent-date">${formatDateShort(e.date)}</span><span class="xp-recent-name">${escapeHtml(day.name)}</span><span class="xp-recent-xp">+${e.xp}</span></div>`;
  }).join('');
  const R=XP_RULES;
  const rules=[
    ['Finish a workout',`+${R.workout}`],
    ['Each working set',`+${R.perSet} (max ${R.maxSetXP})`],
    ['Each minute of cardio',`+${R.perCardioMin} (max ${R.maxCardioXP})`],
    ['Beat a personal record',`+${R.pr} each`],
    ['Complete a bonus workout',`+${R.bonusWorkout}`],
    ['3rd training day in a week',`+${R.hatTrick}`],
    ['5th training day in a week',`+${R.beastWeek}`],
    ['Weekly streak',`+${R.streakPerWeek}/week (max ${R.maxStreak})`],
  ].map(([k,v])=>`<div class="xp-rule"><span>${k}</span><span>${v}</span></div>`).join('');
  return `<div class="xp-card">
    ${renderLevelCard(info)}
    <div class="xp-card-sub">${info.total.toLocaleString()} XP total</div>
    ${recent?`<div class="xp-recent"><div class="section-label">Recent XP</div>${recent}</div>`:'<div class="xp-card-sub">Finish a workout to earn your first XP.</div>'}
    <details class="xp-rules"><summary>How to earn XP</summary>${rules}</details>
  </div>`;
}
