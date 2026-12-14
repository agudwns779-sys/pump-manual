/* ────────────────────────────────────────────────────────────────
   펌프·장비 통합 매뉴얼 — 사내 공용 실시간 동기화
   · 수정분(브랜드·라인·장비·부품·사진)을 Firebase Realtime Database 에
     항목 ID 별 키로 나눠 저장합니다. (여러 명이 동시에 고쳐도 서로 덮어쓰지 않음)
   · 시작할 때 / 창을 다시 볼 때 / 10초마다 다른 직원의 수정을 받아 화면에 반영합니다.
   · 저장 위치: https://pump-manual-default-rtdb.firebaseio.com/pump_edits
   · 민감 정보(토큰·비밀번호)는 넣지 않습니다. 주소만 씁니다.
   ──────────────────────────────────────────────────────────────── */
(function(){
'use strict';

var BASE    = 'https://pump-manual-default-rtdb.firebaseio.com/pump_edits';
var KINDS   = ['brands','series','items','newBrands','newSeries','partPhotos'];
var LS_EDITS= 'pump_manual_custom_edits_v1';
var LS_TS   = 'pump_sync_ts_v1';
var LS_SEEN = 'pump_sync_intro_v1';
var POLL_MS = 10000;   /* 다른 직원 수정 확인 주기 */
var WATCH_MS= 1500;    /* 내 화면 수정 감지 주기 */
var TMO     = 12000;

/* ── 상태 ── */
var tsMap   = loadTs();     /* {kind:{key:ms}} — 항목별 마지막 저장 시각 */
var base    = null;         /* 공용 DB에 저장되어 있는 내용(항목 표) */
var lastRev = 'none';
var inflight = 0;
var state   = 'idle';       /* idle | busy | ok | err */
var queueT  = null;
var started = false;

/* ── 유틸 ── */
function encKey(k){ return encodeURIComponent(String(k)).replace(/\./g, '%2E'); }
function decKey(k){ try { return decodeURIComponent(k); } catch(e){ return k; } }
function nowMs(){ return Date.now(); }
function pad(n){ return (n<10?'0':'')+n; }
function hhmmss(){ var d=new Date(); return pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds()); }

/* 키 순서에 흔들리지 않는 비교용 문자열 */
function stable(o){
  if (o === null || typeof o !== 'object') return JSON.stringify(o);
  if (Array.isArray(o)) return '[' + o.map(stable).join(',') + ']';
  return '{' + Object.keys(o).sort().map(function(k){ return JSON.stringify(k) + ':' + stable(o[k]); }).join(',') + '}';
}
function sig(o){ return stable(o); }

function loadTs(){
  var o = {};
  KINDS.forEach(function(k){ o[k] = {}; });
  try {
    var raw = localStorage.getItem(LS_TS);
    var j = raw ? JSON.parse(raw) : null;
    if (j && typeof j === 'object'){
      KINDS.forEach(function(k){ if (j[k] && typeof j[k] === 'object') o[k] = j[k]; });
    }
  } catch(e){}
  return o;
}
function saveTs(){
  try { localStorage.setItem(LS_TS, JSON.stringify(tsMap)); } catch(e){}
}
function P(){ return (window.PMEDIT && window.PMEDIT.P) || null; }

/* 수정분(P)을 항목 ID 별 표로 바꾼다 */
function mapsOf(p){
  p = p || {};
  var m = {};
  KINDS.forEach(function(k){ m[k] = {}; });
  ['brands','series','items','partPhotos'].forEach(function(k){
    var o = p[k];
    if (o && typeof o === 'object' && !Array.isArray(o)){
      Object.keys(o).forEach(function(kk){ m[k][kk] = o[kk]; });
    }
  });
  ['newBrands','newSeries'].forEach(function(k){
    var a = Array.isArray(p[k]) ? p[k] : [];
    a.forEach(function(v,i){ if (v && typeof v === 'object') m[k][v.id || ('#'+i)] = v; });
  });
  return m;
}

/* 표를 다시 P 안으로 (P 객체는 그대로 두고 속성만 바꾼다) */
function applyMapsToP(m, order){
  var p = P(); if (!p) return false;
  p.brands     = m.brands;
  p.series     = m.series;
  p.items      = m.items;
  p.partPhotos = m.partPhotos;
  ['newBrands','newSeries'].forEach(function(k){
    var keys = Object.keys(m[k]);
    keys.sort(function(a,b){
      var ta = (order && order[k] && order[k][a]) || 0, tb = (order && order[k] && order[k][b]) || 0;
      return ta - tb;
    });
    p[k] = keys.map(function(x){ return m[k][x]; });
  });
  try { window.PMEDIT.save(); } catch(e){}
  return true;
}

function current(){ return mapsOf(P()); }
function sameSig(){ return sig(current()) === sig(base || {}); }

/* ── 상태 배지 ── */
var badge = null;
function buildBadge(){
  var top = document.querySelector('.topbar .tb-in .brandrow');
  if (!top || document.getElementById('pmSync')) return;
  var d = document.createElement('div');
  d.id = 'pmSync';
  d.className = 'pmsync';
  d.innerHTML = '<span class="dot" aria-hidden="true"></span>'
    + '<span class="txt" id="pmSyncTxt">공용 DB 연결 중…</span>'
    + '<button type="button" id="pmSyncNow" title="지금 다른 직원의 수정을 받아옵니다">⟳ 새로고침</button>';
  top.insertAdjacentElement('afterend', d);
  var css = document.createElement('style');
  css.textContent = ''
    + '.pmsync{display:flex;align-items:center;gap:6px;margin:6px 0 0;font-size:.66rem;color:#9fb3c4;line-height:1.5;min-width:0}'
    + '.pmsync .dot{width:8px;height:8px;border-radius:50%;background:#8ea4b7;flex:0 0 auto}'
    + '.pmsync .txt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}'
    + '.pmsync b{color:#eaf2f9;font-weight:700}'
    + '.pmsync button{margin-left:auto;flex:0 0 auto;background:#263442;border:1px solid #3a4d5f;color:#dbe7f1;border-radius:8px;padding:3px 8px;font-size:.64rem;font-weight:700;cursor:pointer;font-family:inherit}'
    + '.pmsync button:active{transform:translateY(1px)}'
    + '.pmsync.ok .dot{background:#4fd1a0;box-shadow:0 0 0 3px rgba(79,209,160,.16)}'
    + '.pmsync.busy .dot{background:#ffb020;animation:pmsyncPulse 1s ease-in-out infinite}'
    + '.pmsync.err .dot{background:#ff6b5e;box-shadow:0 0 0 3px rgba(255,107,94,.18)}'
    + '@keyframes pmsyncPulse{0%,100%{opacity:1}50%{opacity:.25}}'
    + '@media (prefers-reduced-motion:reduce){.pmsync.busy .dot{animation:none}}'
    + '@media (max-width:520px){.pmsync{font-size:.62rem}}';
  document.head.appendChild(css);
  badge = d;
  document.getElementById('pmSyncNow').addEventListener('click', manualRefresh);
}
function paint(s, text){
  state = s;
  if (!badge) badge = document.getElementById('pmSync');
  if (!badge) return;
  badge.className = 'pmsync ' + (s === 'ok' ? 'ok' : s === 'busy' ? 'busy' : s === 'err' ? 'err' : '');
  var t = document.getElementById('pmSyncTxt');
  if (t) t.innerHTML = text;
}
function paintState(note){
  if (!navigator.onLine) { paint('err', '오프라인 — 수정은 이 브라우저에 저장됩니다'); return; }
  if (inflight > 0) { paint('busy', '공용 DB 동기화 중…'); return; }
  if (state === 'err') { paint('err', '공용 DB 연결 실패 — 이 브라우저에만 저장됨'); return; }
  paint('ok', '공용 DB 동기화됨 · <b>' + hhmmss() + '</b>' + (note ? ' · ' + note : ''));
}

function toast(msg){
  if (window.PMUI && window.PMUI.toast) { try { window.PMUI.toast(msg); return; } catch(e){} }
  var t = document.getElementById('pmSyncToast');
  if (!t){
    t = document.createElement('div'); t.id = 'pmSyncToast';
    t.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:26px;z-index:9999;'
      + 'background:#16202a;color:#eef5fb;border:1px solid #3a4d5f;border-radius:10px;padding:9px 13px;'
      + 'font:600 .78rem/1.45 Pretendard,system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);max-width:86vw;text-align:center';
    document.body.appendChild(t);
  }
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(toast._t); toast._t = setTimeout(function(){ t.style.display = 'none'; }, 3200);
}

/* ── HTTP ── */
function req(url, opt){
  opt = opt || {};
  var ctl = ('AbortController' in window) ? new AbortController() : null;
  var o = { method: opt.method || 'GET', cache: 'no-store', headers: {} };
  if (opt.body !== undefined){
    o.body = JSON.stringify(opt.body);
    o.headers['Content-Type'] = 'application/json';
  }
  if (ctl){ o.signal = ctl.signal; setTimeout(function(){ try{ ctl.abort(); }catch(e){} }, TMO); }
  inflight++; paintState();
  return fetch(url, o).then(function(r){
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text().then(function(txt){ try { return txt ? JSON.parse(txt) : null; } catch(e){ return null; } });
  }).then(function(j){
    inflight--; return j;
  }, function(e){
    inflight--; throw e;
  });
}

/* ── 받아오기 ── */
function normalizeRemote(tree){
  var r = { values:{}, ts:{}, del:{} };
  KINDS.forEach(function(k){ r.values[k]={}; r.ts[k]={}; r.del[k]={}; });
  if (!tree || typeof tree !== 'object') return r;
  KINDS.forEach(function(k){
    var v = tree[k];
    if (v && typeof v === 'object') Object.keys(v).forEach(function(kk){ r.values[k][decKey(kk)] = v[kk]; });
  });
  var t = tree.ts || {}, d = tree.del || {};
  KINDS.forEach(function(k){
    if (t[k] && typeof t[k] === 'object') Object.keys(t[k]).forEach(function(kk){ r.ts[k][decKey(kk)] = Number(t[k][kk]) || 0; });
    if (d[k] && typeof d[k] === 'object') Object.keys(d[k]).forEach(function(kk){ r.del[k][decKey(kk)] = Number(d[k][kk]) || 0; });
  });
  return r;
}

/* 다른 직원의 수정을 내 화면에 합치기 — 항목별로 더 최근 것만, 아직 안 올린 내 수정은 지킨다 */
function merge(remote){
  var m = current();
  var b0 = base || {};
  var changed = false, deleted = false, n = 0;
  KINDS.forEach(function(kind){
    var t = remote.ts[kind] || {}, d = remote.del[kind] || {}, v = remote.values[kind] || {};
    Object.keys(t).forEach(function(key){
      var rts = t[key], lts = (tsMap[kind] && tsMap[kind][key]) || 0;
      if (rts <= lts) return;
      if (d[key] && d[key] >= rts){                       /* 지워진 항목 */
        if (m[kind][key] !== undefined){ delete m[kind][key]; deleted = true; changed = true; }
        tsMap[kind][key] = rts; return;
      }
      if (!Object.prototype.hasOwnProperty.call(v, key)) return;
      /* 아직 공용 DB에 못 올린 내 수정이면 그대로 둔다 */
      var mine = m[kind] ? m[kind][key] : undefined;
      var theirs = b0[kind] ? b0[kind][key] : undefined;
      if (mine !== undefined && sig(mine) !== sig(theirs)) return;
      m[kind][key] = v[key];
      tsMap[kind][key] = rts;
      changed = true; n++;
    });
    Object.keys(d).forEach(function(key){
      var dts = d[key], lts = (tsMap[kind] && tsMap[kind][key]) || 0;
      if (dts > lts){
        var mine2 = m[kind] ? m[kind][key] : undefined;
        var theirs2 = b0[kind] ? b0[kind][key] : undefined;
        if (mine2 !== undefined && sig(mine2) === sig(theirs2) && m[kind][key] !== undefined){
          delete m[kind][key]; deleted = true; changed = true; n++;
        }
        tsMap[kind][key] = dts;
      }
    });
  });
  if (!changed) return 0;
  applyMapsToP(m, tsMap);
  saveTs();
  base = m;
  if (deleted){
    toast('공용 DB에서 항목이 삭제되었습니다 — 화면을 새로 고칩니다.');
    setTimeout(function(){ location.reload(); }, 700);
  } else {
    try {
      window.PMEDIT.apply();
      if (window.PMUI && window.PMUI.rebuildSearch) { try { window.PMUI.rebuildSearch(); } catch(e){} }
      window.PMEDIT.rerender();
    } catch(e){ try { location.reload(); } catch(e2){} }
    toast('다른 직원의 수정 ' + n + '건을 반영했습니다.');
  }
  return n;
}

function pullFull(){
  return req(BASE + '.json').then(function(tree){
    var r = normalizeRemote(tree);
    lastRev = (tree && tree.meta && tree.meta.rev) ? String(tree.meta.rev) : 'none';
    var empty = true;
    KINDS.forEach(function(k){ if (Object.keys(r.ts[k]).length) empty = false; });
    if (empty && !Object.keys(tsMap.brands).length){
      /* 공용 DB가 비어 있으면 이 브라우저의 수정분을 올린다 */
      var m = current(), any = false;
      KINDS.forEach(function(k){ if (Object.keys(m[k]).length) any = true; });
      base = null;
      if (any) return push();
      base = m;
      return 0;
    }
    var n = merge(r);
    if (!base){ base = current(); }
    return n;
  });
}

function pullChanges(){
  return req(BASE + '/meta.json').then(function(meta){
    var rev = (meta && meta.rev) ? String(meta.rev) : 'none';
    if (rev === lastRev) return 0;
    return Promise.all([ req(BASE + '/ts.json'), req(BASE + '/del.json') ]).then(function(res){
      var ts = res[0] || {}, del = res[1] || {};
      var need = [];
      KINDS.forEach(function(kind){
        var t = ts[kind] || {}, d = del[kind] || {};
        Object.keys(t).forEach(function(kk){
          var key = decKey(kk), rts = Number(t[kk]) || 0, lts = (tsMap[kind] && tsMap[kind][key]) || 0;
          if (rts > lts && !(d[kk] && Number(d[kk]) >= rts)) need.push([kind, key, kk, rts]);
        });
      });
      return Promise.all(need.map(function(x){
        return req(BASE + '/' + x[0] + '/' + x[2] + '.json').then(function(v){
          return { kind:x[0], key:x[1], val:v };
        }, function(){ return null; });
      })).then(function(got){
        var r = { values:{}, ts:{}, del:{} };
        KINDS.forEach(function(k){ r.values[k]={}; r.ts[k]={}; r.del[k]={}; });
        KINDS.forEach(function(k){
          var t = ts[k] || {}, d = del[k] || {};
          Object.keys(t).forEach(function(kk){ r.ts[k][decKey(kk)] = Number(t[kk]) || 0; });
          Object.keys(d).forEach(function(kk){ r.del[k][decKey(kk)] = Number(d[kk]) || 0; });
        });
        got.forEach(function(f){
          if (f && f.val !== null && f.val !== undefined) r.values[f.kind][f.key] = f.val;
        });
        lastRev = rev;
        return merge(r);
      });
    });
  });
}

/* ── 올리기 ── */
function diffLocal(){
  var m = current(), b = base || {};
  var patch = {}, deletes = [], now = nowMs();
  var removals = 0, baseKeys = 0;
  KINDS.forEach(function(kind){
    var bb = b[kind] || {}, c = m[kind] || {};
    baseKeys += Object.keys(bb).length;
    Object.keys(c).forEach(function(key){
      var same = Object.prototype.hasOwnProperty.call(bb, key) && sig(bb[key]) === sig(c[key]);
      if (!same){
        patch['ts/' + kind + '/' + encKey(key)] = now;
        patch[kind + '/' + encKey(key)] = c[key];
        if (!tsMap[kind]) tsMap[kind] = {};
        tsMap[kind][key] = now;
      }
    });
    Object.keys(bb).forEach(function(key){
      if (!Object.prototype.hasOwnProperty.call(c, key)){ removals++; deletes.push([kind, key]); }
    });
  });
  return { patch:patch, deletes:deletes, removals:removals, baseKeys:baseKeys, now:now, maps:m };
}

function push(){
  var d = diffLocal();
  var bulk = d.removals > 3 || (d.removals > 0 && d.removals >= d.baseKeys);
  if (bulk){
    /* 브라우저 쪽에서 통째로 지운 경우 — 공용 DB는 건드리지 않고 되살린다 */
    d.deletes.forEach(function(x){ if (tsMap[x[0]]) delete tsMap[x[0]][x[1]]; });
    saveTs();
    base = null;
    toast('이 브라우저의 편집만 비웠습니다 — 공용 DB 내용은 그대로입니다.');
    return pullFull().then(function(){ base = current(); return 0; });
  }
  var body = d.patch;
  if (!Object.keys(body).length && !d.deletes.length) return Promise.resolve(0);

  var chain = Promise.resolve();
  d.deletes.forEach(function(x){
    chain = chain.then(function(){
      return req(BASE + '/' + x[0] + '/' + encKey(x[1]) + '.json', { method:'DELETE' });
    }).then(function(){
      body['del/' + x[0] + '/' + encKey(x[1])] = d.now;
      body['ts/' + x[0] + '/' + encKey(x[1])] = null;
      if (tsMap[x[0]]) tsMap[x[0]][x[1]] = d.now;
    }, function(){ /* 삭제 실패는 다음 차례에 다시 */ });
  });
  return chain.then(function(){
    if (!Object.keys(body).length) return 0;
    body['meta'] = { rev: String(nowMs()) + '-' + Math.random().toString(36).slice(2,7), at: d.now };
    return req(BASE + '.json', { method:'PATCH', body: body }).then(function(){
      /* 내가 저장한 사이에 다른 직원이 올린 것이 있을 수 있으니 곧바로 한 번 더 받아온다 */
      lastRev = '';
      base = d.maps;
      saveTs();
      pullSoon(600);
      return 1;
    });
  });
}

/* ── 감시·주기 ── */
function schedulePush(){
  clearTimeout(queueT);
  queueT = setTimeout(function(){
    if (sameSig()) return;
    paint('busy', '공용 DB에 저장 중…');
    push().then(function(){ paintState(); }, function(){ state = 'err'; paintState(); });
  }, 450);
}

function watchLocal(){
  if (document.hidden || inflight > 0) return;
  if (!P()) return;
  if (!sameSig()) schedulePush();
}

var pullT = null;
function pullSoon(ms){
  clearTimeout(pullT);
  pullT = setTimeout(function(){ poll(); }, ms || 600);
}

function poll(){
  if (document.hidden || inflight > 0) return;
  pullChanges().then(function(n){
    if (state === 'err') state = 'ok';
    paintState(n ? ('받음 ' + n + '건') : '');
  }, function(){
    state = 'err'; paintState();
  });
}

function manualRefresh(){
  if (inflight > 0) return;
  paint('busy', '공용 DB에서 받아오는 중…');
  var before = sig(current());
  pullChanges().then(function(){
    if (before === sig(current())) toast('이미 최신입니다.');
    paintState();
  }, function(){
    state = 'err'; paintState();
    toast('공용 DB에 연결하지 못했습니다. 네트워크를 확인해 주세요.');
  });
}

/* 첫 진입 — 전체 동기화 */
function boot(){
  if (started) return; started = true;
  buildBadge();
  paint('busy', '공용 DB에서 불러오는 중…');
  pullFull().then(function(n){
    if (!base) base = current();
    paintState(n ? ('받음 ' + n + '건') : '');
    if (!localStorage.getItem(LS_SEEN)){
      try { localStorage.setItem(LS_SEEN, '1'); } catch(e){}
      setTimeout(function(){
        toast('사내 공용판입니다 — 고친 내용이 회사 공용 DB에 저장되고 다른 직원 화면에도 반영됩니다.');
      }, 1400);
    }
  }, function(){
    state = 'err'; paintState();
    base = current();
  }).then(function(){
    setInterval(watchLocal, WATCH_MS);
    setInterval(poll, POLL_MS);
    window.addEventListener('focus', function(){ poll(); });
    document.addEventListener('visibilitychange', function(){ if (!document.hidden) poll(); });
    window.addEventListener('online', function(){ poll(); });
  });
}

/* 초기화 버튼 — 공용 DB는 건드리지 않고 이 브라우저의 캐시만 지운다 */
window.addEventListener('click', function(e){
  var t = e.target && e.target.closest && e.target.closest('[data-pmact="reset-yes"]');
  if (!t) return;
  e.preventDefault();
  e.stopPropagation();
  try { localStorage.removeItem(LS_EDITS); localStorage.removeItem(LS_TS); } catch(e2){}
  setTimeout(function(){ location.reload(); }, 150);
}, true);

/* 시작 — 편집 모듈(PMEDIT)이 준비된 뒤 */
function waitForEditor(tries){
  if (window.PMEDIT && document.querySelector('.topbar .tb-in')) { boot(); return; }
  if ((tries || 0) > 300) return;
  setTimeout(function(){ waitForEditor((tries||0) + 1); }, 100);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function(){ waitForEditor(0); });
else waitForEditor(0);

window.PMSYNC = {
  pull: manualRefresh,
  push: push,
  full: pullFull,
  current: current,
  state: function(){ return { state:state, rev:lastRev, inflight:inflight, ts:tsMap, base:base }; }
};
})();

/* ────────────────────────────────────────────────────────────────
   홈 화면 설치 · 오프라인 (2026-12-14)
   · 현장·창고에서 신호가 약해도 매뉴얼이 열리도록 sw.js 를 붙입니다.
   · 매뉴얼 본문(index.html)은 빌드 산출물이라 손대지 않고, 빌드가 그대로
     보존하는 이 파일에서 manifest·아이콘·서비스 워커를 붙입니다.
   · 사진이 든 단독 실행 파일(file://)에서는 아무 것도 하지 않습니다.
   ──────────────────────────────────────────────────────────────── */
(function(){
'use strict';

function addHeadLink(rel, href, extra){
  if (document.head.querySelector('link[rel="' + rel + '"]')) return;
  var l = document.createElement('link');
  l.rel = rel; l.href = href;
  if (extra) Object.keys(extra).forEach(function(k){ l.setAttribute(k, extra[k]); });
  document.head.appendChild(l);
}

function enhance(){
  if (!/^https?:$/.test(location.protocol)) return;   /* file:// 단독 실행판은 그대로 */
  addHeadLink('manifest', 'manifest.webmanifest');
  addHeadLink('apple-touch-icon', 'apple-touch-icon.png');
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', function(){
    navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function(e){
      console.warn('[pump] 오프라인 준비(서비스 워커)를 켜지 못했습니다', e);
    });
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', enhance);
else enhance();
})();
