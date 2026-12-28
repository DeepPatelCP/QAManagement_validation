/* ══════════════════════════════════════════════════════════════════════════
   QA MANAGEMENT — SHARED CORE
   Loaded by the root shell (index.html) and by every child view (views/*.html).

   Root/child model
   ----------------
   index.html owns the connection (URL + PAT + Project), the master selection
   (Project · Sprint · Area) and the tab bar. Each working screen is a child
   page inside #viewFrame. The shell pushes context down with postMessage; a
   child never asks the user to connect and never renders chrome of its own.
   ══════════════════════════════════════════════════════════════════════════ */

/* ── SHARED CONTEXT ───────────────────────────────────────────────────────
   Children keep using these plain globals, exactly as the single-page build
   did; QAChild just keeps them in step with the shell. */
var tfsUrl='', hdrs=null, currentProject='', selectedIter='', selectedIterName='', selectedArea='';
var allIterations=[], allAreas=[], memberList=[];

/* ── ESCAPING ─────────────────────────────────────────────────────────── */
function escHtml(s){if(s==null)return'';return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function escAttr(s){return escHtml(s);}
function escId(s){return String(s).replace(/[^a-zA-Z0-9_-]/g,'_');}

/* ── CLASSIFICATION NODES ─────────────────────────────────────────────── */
function flattenNodes(node,res,d){
    res=res||[]; d=d||0;
    if(!node) return res;
    if(d>0){
        var raw=node.path||node.name;
        var a=node.attributes||{};
        res.push({name:node.name,path:raw.replace(/^\\/,''),id:node.id||null,startDate:a.startDate||null,finishDate:a.finishDate||null});
    }
    if(node.children) node.children.forEach(function(c){flattenNodes(c,res,d+1);});
    return res;
}
/* Leaf name of a classification path ("CasepointARA\PI-2026-6_4" → "PI-2026-6_4"). */
function pathLeaf(p){return String(p||'').split('\\').pop();}
/* WIQL path escaper shared by every query builder. */
function wiqlEscPath(s){return String(s||'').replace(/^\\/,'').replace(/\\Iteration\\/i,'\\').replace(/\\Area\\/i,'\\').replace(/'/g,"''");}

/* ── PILLS ────────────────────────────────────────────────────────────── */
function stateHtml(s){
    var m={Active:'sp-active',Resolved:'sp-resolved',Closed:'sp-closed',Proposed:'sp-proposed'};
    return '<span class="sp '+(m[s]||'sp-proposed')+'">'+escHtml(s)+'</span>';
}
function tagHtml(tags){
    if(!tags) return '';
    return tags.split(';').map(function(t){return t.trim();}).filter(Boolean).map(function(t){
        var l=t.toLowerCase(), c='';
        if(l.indexOf('deliverables adhoc')>-1)       c='tp-adhoc';
        else if(l.indexOf('deliverables onhold')>-1) c='tp-onhold';
        else if(l.indexOf('non-deliverable')>-1)     c='tp-nondel';
        else if(l.indexOf('deliverable')>-1)         c='tp-del';
        return c?'<span class="tp '+c+'">'+escHtml(t)+'</span>':'';
    }).join('');
}

/* ── OVERLAYS / FEEDBACK ──────────────────────────────────────────────── */
function showLoading(m){
    var t=document.getElementById('loadingText'), o=document.getElementById('loadingOverlay');
    if(t) t.textContent=m||'Loading…';
    if(o) o.classList.add('vis');
}
function hideLoading(){var o=document.getElementById('loadingOverlay');if(o)o.classList.remove('vis');}
function setBadge(t,c){var b=document.getElementById('connBadge');if(b){b.textContent=t;b.className='badge '+c;}}
var _tt;
function showToast(msg,type){
    type=type||'ok';
    var el=document.getElementById('toast');
    if(!el) return;
    el.innerHTML=msg;
    var cols={ok:'rgba(16,185,129,.4)',err:'rgba(239,68,68,.4)',warn:'rgba(245,158,11,.4)',info:'rgba(99,102,241,.4)'};
    el.style.borderColor=cols[type]||'var(--bs)';
    el.classList.add('show');
    clearTimeout(_tt);_tt=setTimeout(function(){el.classList.remove('show');},4500);
}
function showErrorPanel(title,detail){
    var p=document.getElementById('errPanel');
    if(!p){
        p=document.createElement('div');p.id='errPanel';
        p.style.cssText='position:fixed;bottom:72px;right:20px;z-index:1001;max-width:500px;width:calc(100vw - 40px);'+
            'background:var(--bg2);border:1px solid rgba(239,68,68,.5);border-radius:10px;padding:14px 16px;font-size:.73rem;color:#fca5a5;box-shadow:0 8px 28px var(--sh);';
        document.body.appendChild(p);
    }
    p.innerHTML='<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px;">'+
        '<strong style="color:#f87171;">❌ '+escHtml(title)+'</strong>'+
        '<button onclick="this.parentElement.parentElement.style.display=\'none\'" style="background:none;border:none;cursor:pointer;color:var(--tm);font-size:1rem;padding:0;">✕</button></div>'+
        '<pre style="font-size:.62rem;color:var(--tm);white-space:pre-wrap;word-break:break-all;background:var(--inp);border-radius:5px;padding:7px;max-height:160px;overflow-y:auto;margin:0;">'+escHtml(detail)+'</pre>';
    p.style.display='block';
}

/* ── PAGINATION ───────────────────────────────────────────────────────────
   `prefix` maps to the page's {prefix}GoPage / {prefix}SetPageSize handlers. */
function pagerHtml(prefix,total,page,pageSize){
    var totalPages=Math.max(1,Math.ceil(total/pageSize));
    page=Math.min(Math.max(1,page),totalPages);
    var start=total?((page-1)*pageSize+1):0;
    var end=Math.min(page*pageSize,total);
    var opts=[5,10,20,40,50,100].map(function(s){return'<option value="'+s+'"'+(s===pageSize?' selected':'')+'>'+s+'</option>';}).join('');
    return '<div class="pager-inner">'+
        '<div class="pager-size"><span>Rows</span>'+
            '<select onchange="'+prefix+'SetPageSize(this.value)">'+opts+'</select>'+
            '<span>per page</span></div>'+
        '<div class="pager-info">'+(total?('Showing '+start+'–'+end+' of '+total):'No records')+'</div>'+
        '<div class="pager-nav">'+
            '<button class="btn btn-ghost btn-xs" '+(page<=1?'disabled':'')+' onclick="'+prefix+'GoPage(1)" title="First">«</button>'+
            '<button class="btn btn-ghost btn-xs" '+(page<=1?'disabled':'')+' onclick="'+prefix+'GoPage('+(page-1)+')" title="Previous">‹</button>'+
            '<span class="pager-page">Page '+page+' / '+totalPages+'</span>'+
            '<button class="btn btn-ghost btn-xs" '+(page>=totalPages?'disabled':'')+' onclick="'+prefix+'GoPage('+(page+1)+')" title="Next">›</button>'+
            '<button class="btn btn-ghost btn-xs" '+(page>=totalPages?'disabled':'')+' onclick="'+prefix+'GoPage('+totalPages+')" title="Last">»</button>'+
        '</div>'+
    '</div>';
}

/* ══ RESIZABLE COLUMNS ════════════════════════════════════════════════════
   Width lives in a CSS custom property on <html>, which both the <th> and the
   matching <td> read — so a re-rendered table keeps the user's width without
   any per-cell bookkeeping. Widths persist per browser in localStorage.

   Markup contract:  <th class="… resz" data-wvar="--w-tl-title" data-wmin="120">
   Call QAGrid.mountResizers(root) after any render that rebuilds the header. */
var QAGrid=(function(){
    var STORE='qa_colw';
    function all(){ try{return JSON.parse(localStorage.getItem(STORE)||'{}');}catch(e){return{};} }
    function save(v,px){ var m=all(); m[v]=px; try{localStorage.setItem(STORE,JSON.stringify(m));}catch(e){} }
    function apply(v,px){ document.documentElement.style.setProperty(v,px+'px'); }
    /* Re-apply every stored width — call once on page load. */
    function restore(){ var m=all(); Object.keys(m).forEach(function(v){apply(v,m[v]);}); }
    function current(th,v){
        var px=parseFloat(getComputedStyle(document.documentElement).getPropertyValue(v));
        return px||th.getBoundingClientRect().width;
    }
    function mount(th){
        if(th.querySelector('.col-resizer')) return;
        var v=th.dataset.wvar; if(!v) return;
        var min=parseInt(th.dataset.wmin||'90',10);
        var max=parseInt(th.dataset.wmax||'900',10);
        var h=document.createElement('span');
        h.className='col-resizer';
        h.title='Drag to resize · double-click to reset';
        th.appendChild(h);
        var x0=0, w0=0;
        function move(e){
            var px=Math.min(max,Math.max(min,w0+(e.clientX-x0)));
            apply(v,px);
        }
        function up(){
            document.removeEventListener('mousemove',move);
            document.removeEventListener('mouseup',up);
            document.body.classList.remove('col-resizing');
            h.classList.remove('dragging');
            save(v,Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue(v))||w0));
        }
        h.addEventListener('mousedown',function(e){
            e.preventDefault(); e.stopPropagation();
            x0=e.clientX; w0=current(th,v);
            h.classList.add('dragging');
            document.body.classList.add('col-resizing');
            document.addEventListener('mousemove',move);
            document.addEventListener('mouseup',up);
        });
        h.addEventListener('dblclick',function(e){
            e.preventDefault(); e.stopPropagation();
            document.documentElement.style.removeProperty(v);
            var m=all(); delete m[v];
            try{localStorage.setItem(STORE,JSON.stringify(m));}catch(e2){}
        });
        h.addEventListener('click',function(e){e.stopPropagation();});
    }
    function mountResizers(root){
        (root||document).querySelectorAll('th.resz[data-wvar]').forEach(mount);
    }
    return {restore:restore,mountResizers:mountResizers};
})();

/* ══ SHELL ↔ CHILD BRIDGE ═════════════════════════════════════════════════
   Messages, shell → child:
     {t:'ctx',  ctx}   full context (connection + master selection)
     {t:'load'}        the master Load button was pressed
     {t:'theme', dark}
   Child → shell:
     {t:'ready'}                   child booted, send context
     {t:'loadbtn', label, show}    what the master Load button should read
     {t:'busy', on}                child is fetching (shell dims the Load button)
     {t:'toast', msg, kind}        surface a message in the shell's toast
   file:// pages are opaque origins, so '*' is the only workable target. */

var QAShell=(function(){
    var frame=null, pending=null;
    function target(){ return frame&&frame.contentWindow; }
    function post(m){ var w=target(); if(w) w.postMessage(m,'*'); }
    return {
        bind:function(f){frame=f;},
        /* Queue context until the child announces itself. */
        setContext:function(ctx){ pending=ctx; post({t:'ctx',ctx:ctx}); },
        flush:function(){ if(pending) post({t:'ctx',ctx:pending}); },
        load:function(){ post({t:'load'}); },
        theme:function(dark){ post({t:'theme',dark:dark}); }
    };
})();

var QAChild=(function(){
    var onCtx=null, onLoad=null, booted=false;
    function applyTheme(dark){
        document.body.classList.toggle('light',!dark);
    }
    function toShell(m){ try{ parent.postMessage(m,'*'); }catch(e){} }
    window.addEventListener('message',function(e){
        var d=e.data||{};
        if(d.t==='ctx'){
            var c=d.ctx||{};
            tfsUrl=c.tfsUrl||'';
            hdrs=c.pat?{'Authorization':'Basic '+btoa(':'+c.pat),'Content-Type':'application/json'}:null;
            currentProject=c.project||'';
            selectedIter=c.iter||'';
            selectedIterName=c.iterName||pathLeaf(c.iter);
            selectedArea=c.area||'';
            allIterations=c.iterations||[];
            allAreas=c.areas||[];
            applyTheme(c.dark!==false);
            if(onCtx) onCtx(c,!booted);
            booted=true;
        }else if(d.t==='load'){
            if(onLoad) onLoad();
        }else if(d.t==='theme'){
            applyTheme(!!d.dark);
        }
    });
    return {
        /* fn(ctx, isFirst) — fires on every context push from the shell. */
        onContext:function(fn){onCtx=fn;},
        /* fn() — fires when the master Load button is pressed. */
        onLoad:function(fn){onLoad=fn;},
        /* Tell the shell what its Load button should say (or hide it). */
        loadButton:function(label,show){toShell({t:'loadbtn',label:label,show:show!==false});},
        busy:function(on){toShell({t:'busy',on:!!on});},
        toast:function(msg,kind){toShell({t:'toast',msg:msg,kind:kind||'ok'});},
        ready:function(){toShell({t:'ready'});}
    };
})();

/* Restore stored column widths as early as possible so the first paint is right. */
QAGrid.restore();
