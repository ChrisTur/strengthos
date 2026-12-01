// ── Boot, auth, hydration, view routing, date utils, notifications ──────────────────────────────────────────────

// ── View switcher ─────────────────────────────────────────────────────────────
// Tabs (bottom bar): Home · Progress · ▶ Workout · History · Profile.
// 'log' is the workout logger behind the raised centre button; 'dashboard' is Progress.
const VIEWS=['home','dashboard','log','history','profile'];
let _currentView='home';
function currentView(){ return _currentView; }
function showView(view){
  if(!VIEWS.includes(view)) view='home';
  const changed=view!==_currentView;
  _currentView=view;
  VIEWS.forEach(v=>{
    const el=document.getElementById(v+'-view'); if(el) el.style.display=v===view?'block':'none';
    const tab=document.getElementById('nav-'+v);
    if(tab){ tab.classList.toggle('active',v===view); if(v===view) tab.setAttribute('aria-current','page'); else tab.removeAttribute('aria-current'); }
  });
  renderCurrentView();
  if(changed) window.scrollTo(0,0);
}
// Re-render whichever tab is showing (after a profile switch, goal change…).
function renderCurrentView(){
  const v=_currentView;
  if(v==='home') renderHome();
  else if(v==='history') renderHistory();
  else if(v==='dashboard') renderDashboard();
  else if(v==='profile') renderProfileView();
}
// ── Utilities ─────────────────────────────────────────────────────────────────
function formatDate(iso){
  const[y,m,d]=iso.split('-');
  return new Date(+y,+m-1,+d).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric',year:'numeric'});
}
function formatDateShort(iso){
  const[y,m,d]=iso.split('-');
  return new Date(+y,+m-1,+d).toLocaleDateString('en-US',{month:'short',day:'numeric'});
}
function fmtShort(iso){
  const[,m,d]=iso.split('-'); return +m+'/'+d;
}
// ── Init ──────────────────────────────────────────────────────────────────────
function initApp(){
  initProfiles();
  setActiveDate(TODAY);
  renderProfileSelector();
  populateHistoryFilters();
  document.getElementById('deload-banner').style.display=isDeload()?'':'none';
  renderWeekGrid();
  renderDetail();
  showView('home');
  initNotifications();
}
// ── Auth ──────────────────────────────────────────────────────────────────────
// Sign-in screen and account management live in js/auth.js.
function _hydrateLocalStorage(settings, sessions, drafts, bodyWeight){
  // settings.profile is just the account's registered name, used only to seed the
  // local multi-profile list the very first time (empty device/browser). Re-adding
  // it unconditionally on every hydrate (i.e. every page load) resurrected profiles
  // right after they were deleted, since this runs on every refresh while logged in.
  const profile = settings.profile || 'Me';
  let profiles = loadProfiles();
  if(!profiles.length){ profiles=[profile]; saveProfiles(profiles); }
  if(profiles.includes(profile)) setActiveProfile(profile);
  else if(!getActiveProfile()||!profiles.includes(getActiveProfile())) setActiveProfile(profiles[0]);
  if(settings.goal)         setGoal(settings.goal);
  if(settings.dpw)          setDaysPerWeek(settings.dpw);
  if(settings.weightUnit)   setWeightUnit(settings.weightUnit);
  if(settings.cardioLevel)  setCardioLevel(settings.cardioLevel);
  if(settings.equipment)    setEquipment(settings.equipment);
  if(settings.disliked)     saveDisliked(settings.disliked);
  if(settings.aiPlan)       setAIPlan(settings.aiPlan);
  if(settings.customDays && Object.keys(settings.customDays).length) setCustomDays(settings.customDays);
  // Written straight to localStorage (not via setWeekTemplate/saveSchedule) so
  // restoring server state doesn't immediately re-fire a sync call echoing the
  // same data right back to the server it just came from.
  if(settings.weekTemplate && settings.weekTemplate.length===7){
    localStorage.setItem(weekTemplateKey(getActiveProfile()),JSON.stringify(settings.weekTemplate));
  }
  if(settings.scheduleOverrides){
    localStorage.setItem(scheduleKey(getActiveProfile()),JSON.stringify(settings.scheduleOverrides));
  }
  // A blind overwrite here can silently drop a session or draft that was saved
  // locally but hadn't finished syncing to the server yet — e.g. the auto-reload
  // on a new deploy (see app.js's controllerchange handler) firing mid-sync. So:
  // sessions merge by id rather than replace (recovers anything local-only the
  // server doesn't know about yet), and drafts only fill dates with no local
  // copy at all, since an existing local draft may be strictly newer than
  // whatever stale snapshot last reached the server.
  const localSessions=loadSessions();
  const serverIds=new Set(sessions.map(s=>String(s.id)));
  const localOnly=localSessions.filter(s=>!serverIds.has(String(s.id)));
  saveSessions([...sessions,...localOnly].sort((a,b)=>String(a.date).localeCompare(b.date)));
  if(drafts){
    Object.entries(drafts).forEach(([date,d])=>{
      const key=draftKey(date,getActiveProfile());
      if(localStorage.getItem(key)==null) localStorage.setItem(key,JSON.stringify(d));
    });
  }
  if(bodyWeight) localStorage.setItem(bwKey(getActiveProfile()),JSON.stringify(bodyWeight));
  localStorage.setItem('wt_onboarded','1');
}
async function _hydrateAndLaunch(){
  const { settings, sessions, drafts, bodyWeight } = await apiLoadUserData();
  _hydrateLocalStorage(settings, sessions, drafts, bodyWeight);
  document.getElementById('auth-screen').style.display = 'none';
  document.getElementById('app').style.display = '';
  initApp();
}
function logout(){
  apiLogout(); // must run before clearAuthToken() — it needs the current token to revoke it
  clearAuthToken();
  document.getElementById('app').style.display = 'none';
  showAuthScreen();
}
async function _boot(){
  initTheme();
  const token = getAuthToken();
  if(token){
    try {
      await _hydrateAndLaunch();
      return;
    } catch(e){
      if(e.status===401) clearAuthToken();
      else {
        // network error — fall back to cached localStorage
        if(needsOnboarding()) showOnboarding();
        else { document.getElementById('app').style.display=''; initApp(); }
        return;
      }
    }
  }
  const note = sessionStorage.getItem('wt_auth_note');
  sessionStorage.removeItem('wt_auth_note');
  showAuthScreen(note);
}
// ── Push notifications ────────────────────────────────────────────────────────
// Browsers only re-check sw.js for changes roughly every 24h by default, and
// on iOS an installed home-screen PWA is a separate context that reopening
// Safari doesn't touch at all — both meant a shipped fix could sit unseen
// indefinitely even after closing/reopening the app. Forcing an update check
// on every load, and reloading once a new worker actually takes over, makes
// picking up a new deploy automatic instead of requiring the user to guess
// at manual cache-clearing steps.
let _swReloadedForUpdate=false;
if('serviceWorker' in navigator){
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(_swReloadedForUpdate) return;
    _swReloadedForUpdate=true;
    window.location.reload();
  });
}
async function initNotifications(){
  if(!('serviceWorker' in navigator)) return;
  try{
    const reg=await navigator.serviceWorker.register('/sw.js');
    reg.update();
  }catch(e){ console.warn('SW:',e); }
  if(Notification.permission==='granted'&&getReminderEnabled()) checkWorkoutReminder();
}
async function checkWorkoutReminder(){
  if(!getReminderEnabled()||Notification.permission!=='granted') return;
  const today=localDateStr();
  if(localStorage.getItem('wt_notified')===today) return;
  if(activeDayIdx===REST_DAY) return;
  const [rh,rm]=getReminderTime().split(':').map(Number);
  const now=new Date();
  if(now.getHours()<rh||(now.getHours()===rh&&now.getMinutes()<rm)) return;
  const day=getActiveDay(activeDayIdx)||DAYS[activeDayIdx]||{name:'Workout'};
  try{
    const reg=await navigator.serviceWorker.ready;
    await reg.showNotification('StrengthOS 🏋️',{
      body:`Time for ${day.name}! Tap to open your workout.`,
      tag:'workout-reminder',
      renotify:false,
    });
    localStorage.setItem('wt_notified',today);
  }catch(e){console.warn('Notification:',e);}
}
async function enableNotifications(){
  if(!('Notification' in window)){alert('Notifications not supported on this device.');return;}
  const perm=await Notification.requestPermission();
  if(perm==='granted'){
    setReminderEnabled(true);
    renderPrefsModal();
    checkWorkoutReminder();
  } else {
    setReminderEnabled(false);
    renderPrefsModal();
    alert('Permission denied — please enable notifications in your browser/system settings.');
  }
}
function toggleReminder(){
  if(getReminderEnabled()){setReminderEnabled(false);renderPrefsModal();}
  else enableNotifications();
}
function updateReminderTime(t){
  setReminderTime(t);
  localStorage.removeItem('wt_notified');
}
_boot();
document.addEventListener('click',e=>{
  if(!e.target.closest('.ex-controls')) closeExMenus();
});