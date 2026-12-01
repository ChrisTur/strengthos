// ── Home ──────────────────────────────────────────────────────────────────────
// The first tab (strengthOS mockup "Home"): greeting + streak, the level card,
// today's workout, this week at a glance, and recent XP.
// Everything is derived from the same local data the rest of the app uses —
// there's no Home-specific state.

const _AVATAR_COLORS=['#5B8CFF','#FF8A5B','#B794FF','#5BE0B3','#FFD23F'];
function avatarColor(name){
  let h=0; for(const c of String(name||'')) h=(h*31+c.charCodeAt(0))>>>0;
  return _AVATAR_COLORS[h%_AVATAR_COLORS.length];
}
function initials(name){
  const parts=String(name||'?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]||'?')[0]+(parts.length>1?parts[parts.length-1][0]:(parts[0]||'')[1]||'')).toUpperCase();
}
function avatarHTML(name,cls=''){
  return `<span class="avatar ${cls}" style="--av:${avatarColor(name)}" aria-hidden="true">${escapeHtml(initials(name))}</span>`;
}

function _greeting(){
  const h=new Date().getHours();
  return h<5?'Up late':h<12?'Good morning':h<18?'Good afternoon':'Good evening';
}
function _mondayOf(date){
  const d=new Date(date+'T00:00:00'); d.setDate(d.getDate()-((d.getDay()+6)%7)); return localDateStr(d);
}

function renderHome(){
  const el=document.getElementById('home-view'); if(!el) return;
  const name=getActiveProfile();
  const sessions=loadSessions();
  const ledger=computeXPLedger(sessions);
  const info=levelInfo(ledger.total);
  const monday=_mondayOf(TODAY);
  const weekXP=ledger.list.filter(e=>e.date>=monday&&e.date<=TODAY).reduce((a,e)=>a+e.xp,0);
  const streak=calcStats(sessions).weekStreak;

  el.innerHTML=`
    <header class="home-head">
      ${avatarHTML(name,'avatar-lg')}
      <div class="home-hello"><div class="home-greet">${_greeting()}</div><div class="home-name">${escapeHtml(name)}</div></div>
      <button class="streak-pill${streak?'':' is-zero'}" type="button" onclick="showView('dashboard')"
        aria-label="${streak}-week streak — open Progress">${icon('flame',{size:18})}<span>${streak}</span></button>
    </header>

    ${renderLevelCard(info,{weekXP})}

    <div class="section-head"><h2>Today</h2><span class="section-meta">${new Date(TODAY+'T00:00:00').toLocaleDateString([],{weekday:'long',month:'short',day:'numeric'})}</span></div>
    ${_renderTodayCard(sessions,ledger)}

    <div class="section-head"><h2>This week</h2><span class="section-meta">${_weekCount(sessions,monday)}</span></div>
    ${_renderWeekStrip(sessions,monday)}

    ${_renderRecentXP(ledger)}
  `;
}

function _weekCount(sessions,monday){
  const days=new Set(sessions.filter(s=>s.date>=monday&&s.date<=TODAY).map(s=>s.date)).size;
  return `${days} day${days!==1?'s':''} trained`;
}

function _renderTodayCard(sessions,ledger){
  const done=sessions.filter(s=>s.date===TODAY);
  if(done.length){
    const xp=done.reduce((a,s)=>a+((ledger.byId[s.id]||{}).xp||0),0);
    const day=getActiveDay(done[done.length-1].dayIdx);
    return `<div class="today-card is-done">
      <span class="icon-tile tone-accent">${icon('check',{size:22})}</span>
      <div class="today-main"><div class="today-title">${escapeHtml(day?day.name:'Workout')} done</div>
        <div class="today-sub">Nice work — rest up, or add a bonus session.</div></div>
      <div class="today-xp">+${xp}</div>
    </div>
    <button class="cta cta-ghost" type="button" onclick="openTodayWorkout()">View today’s log</button>`;
  }
  const idx=getWorkoutForDate(TODAY);
  const draft=getDraft(TODAY);
  const draftSets=draft&&Array.isArray(draft.exercises)?draft.exercises.reduce((a,e)=>a+(e.sets||[]).filter(isSetDone).length,0):0;
  if(idx===REST_DAY&&!draftSets){
    return `<div class="today-card">
      <span class="icon-tile tone-info">${icon('moon',{size:22})}</span>
      <div class="today-main"><div class="today-title">Rest day</div>
        <div class="today-sub">Recovery is training too. Feeling good? A bonus workout is worth +${BONUS_XP} XP.</div></div>
    </div>
    <button class="cta cta-ghost" type="button" onclick="openTodayWorkout()">Pick a bonus workout</button>`;
  }
  const day=getActiveDay(idx)||{name:'Workout',exercises:[]};
  const n=(day.exercises||[]).length;
  const tags=(day.tags||[]).slice(0,3).map(t=>`<span class="chip">${escapeHtml(t)}</span>`).join('');
  if(draftSets){
    const total=draft.exercises.reduce((a,e)=>a+(e.sets||[]).length,0);
    return `<div class="today-card is-live">
      <span class="icon-tile tone-rival">${icon('dumbbell',{size:22})}</span>
      <div class="today-main"><div class="today-title">${escapeHtml(day.name)}</div>
        <div class="today-sub">In progress · ${draftSets} of ${total} sets logged</div>
        <div class="bar"><span style="width:${Math.round(draftSets/Math.max(total,1)*100)}%"></span></div></div>
    </div>
    <button class="cta" type="button" onclick="openTodayWorkout()">${icon('play',{size:20})} Continue workout</button>`;
  }
  return `<div class="today-card">
    <span class="icon-tile tone-rival">${icon('dumbbell',{size:22})}</span>
    <div class="today-main"><div class="today-title">${escapeHtml(day.name)}</div>
      <div class="today-sub">${n} exercise${n!==1?'s':''}</div>
      ${tags?`<div class="chip-row">${tags}</div>`:''}</div>
    <div class="today-xp">+${XP_RULES.workout}</div>
  </div>
  <button class="cta" type="button" onclick="openTodayWorkout()">${icon('play',{size:20})} Start workout</button>`;
}

function openTodayWorkout(){
  weekOffset=0; setActiveDate(TODAY); renderWeekGrid(); renderDetail();
  showView('log');
}

function _renderWeekStrip(sessions,monday){
  const logged=new Set(sessions.map(s=>s.date));
  const days=Array.from({length:7},(_,i)=>{ const d=new Date(monday+'T00:00:00'); d.setDate(d.getDate()+i); return localDateStr(d); });
  return `<div class="week-strip">${days.map(date=>{
    const idx=getWorkoutForDate(date);
    const rest=idx===REST_DAY;
    const done=logged.has(date);
    const today=date===TODAY;
    const past=date<TODAY;
    const state=done?'done':today?'today':rest?'rest':past?'missed':'planned';
    const dow=new Date(date+'T00:00:00').toLocaleDateString([],{weekday:'narrow'});
    const dayName=rest?'Rest':(getActiveDay(idx)||{}).name||'Workout';
    const label=`${new Date(date+'T00:00:00').toLocaleDateString([],{weekday:'long'})}: ${dayName}${done?', done':today?', today':''}`;
    return `<button class="ws-day ws-${state}${today?' is-today':''}" type="button" aria-label="${escapeHtml(label)}"${today?' aria-current="date"':''} onclick="openDate('${date}')">
      <span class="ws-dow">${dow}</span><span class="ws-dot">${done?icon('check',{size:14}):''}</span></button>`;
  }).join('')}</div>`;
}

function openDate(date){
  const start=new Date(TODAY+'T00:00:00'), d=new Date(date+'T00:00:00');
  weekOffset=Math.floor(Math.round((d-start)/86400000)/7);
  setActiveDate(date); renderWeekGrid(); renderDetail();
  showView('log');
}

function _renderRecentXP(ledger){
  const rows=ledger.list.slice(-3).reverse();
  if(!rows.length) return `<div class="section-head"><h2>Recent XP</h2></div>
    <div class="empty-card">Finish your first workout to start earning XP — +${XP_RULES.workout} for the workout, +${XP_RULES.perSet} per set.</div>`;
  return `<div class="section-head"><h2>Recent XP</h2><button class="link-btn" type="button" onclick="showView('history')">See all</button></div>
    <div class="list-card">${rows.map(e=>{
      const day=getActiveDay(e.dayIdx)||{name:e.dayIdx===REST_DAY?'Rest-day session':'Workout'};
      const pr=e.items.some(i=>i.pr);
      return `<div class="list-row">
        <span class="icon-tile ${pr?'tone-gold':'tone-muted'}">${icon(pr?'trophy':'dumbbell',{size:20})}</span>
        <div class="list-main"><div class="list-title">${escapeHtml(day.name)}</div>
          <div class="list-sub">${formatDateShort(e.date)}${pr?' · New PR':''}</div></div>
        <span class="list-xp">+${e.xp}</span>
      </div>`;
    }).join('')}</div>`;
}
