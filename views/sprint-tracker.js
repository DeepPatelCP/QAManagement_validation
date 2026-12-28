/* SPRINT TRACKER (Tab 4)
   Uses existing tfsUrl + hdrs from task-creator auth
   Self-contained with st* prefix to avoid collisions */

// Sprint Tracker state
var stData=null, stCapData={}, stTeamDaysOff=[], stAllItemsMap={}, stCurSub='summary';
var ST_PROJ='', ST_TEAM='', ST_ITER='';
var stSumPage=1, stSumPageSize=20;   // Sprint Tracker summary pagination

// Column config
var stColsDef=[
    {key:'type',   label:'Type',     vis:true, ren:function(t){var l=(t.type||'').toLowerCase();var ico=l==='bug'?'🛑':l==='task'?'📋':'📌';return ico+' '+stEsc(t.type)}},
    {key:'title',  label:'Title',    vis:true, wide:true, ren:function(t){return'<a class="wi-link" href="'+tfsUrl+'/_workitems/edit/'+t.id+'" target="_blank">#'+t.id+' '+stEsc(t.title)+'</a>'}},
    {key:'state',  label:'State',    vis:true, ren:function(t){var l=(t.state||'').toLowerCase();var s=l==='closed'||l==='resolved'?'background:rgba(16,185,129,.2);color:#34d399':l==='active'?'background:rgba(99,102,241,.2);color:#a5b4fc':'background:var(--inp);color:var(--ts)';return'<span class="st-badge" style="'+s+'">'+stEsc(t.state)+'</span>'}},
    {key:'originalEst', label:'Est(h)',      vis:true,  ren:function(t){return'<span style="color:#c4b5fd">'+(t.originalEst||'-')+'</span>'}},
    {key:'completed',   label:'Done(h)',     vis:true,  ren:function(t){return'<span style="color:#34d399;font-weight:600">'+(t.completed||'-')+'</span>'}},
    {key:'remaining',   label:'Left(h)',     vis:true,  ren:function(t){return'<span style="color:#fbbf24">'+(t.remaining||'-')+'</span>'}},
    {key:'discipline',  label:'Discipline',  vis:false, ren:function(t){return stEsc(t.discipline||'-')}},
    {key:'activity',    label:'Activity',    vis:false, ren:function(t){return stEsc(t.activity||'-')}},
];
var stCols=JSON.parse(JSON.stringify(stColsDef));

function stEsc(t){if(!t)return'';var d=document.createElement('div');d.textContent=t;return d.innerHTML;}
function stFmtD(d){if(!d)return'';var dt=new Date(d);return isNaN(dt)?'':(dt.toLocaleDateString('en-IN',{day:'2-digit',month:'short'}));}
function stFmtT(d){if(!d)return'';var dt=new Date(d);return isNaN(dt)?'':(dt.toLocaleDateString('en-IN',{day:'2-digit',month:'short'})+' '+dt.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',hour12:true}));}
function stDKey(d){return new Date(d).toISOString().slice(0,10);}
function stIsWE(d){var dy=new Date(d).getDay();return dy===0||dy===6;}
function stTKey(){return new Date().toISOString().slice(0,10);}
function stPct(c,o){return o?Math.min(100,Math.round(c/o*100)):0;}
function stIni(n){return(n||'').split(' ').map(function(x){return x[0]||''}).join('').slice(0,2).toUpperCase();}
function stFmt(n){return typeof n==='number'?n.toFixed(1):'-';}
function stDow(d){return['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][new Date(d).getDay()];}

function stGet(url){
    return fetch(url,{headers:hdrs,cache:'no-store'})
        .then(function(r){if(!r.ok)return r.text().then(function(t){throw new Error('HTTP '+r.status+': '+t.substring(0,200))});return r.json()});
}

function stShowProg(msg,el){var e=document.getElementById(el);if(e){e.style.display='block';e.innerHTML='<span style="color:#93c5fd;font-size:.7rem;">⏳ '+stEsc(msg)+'</span>';}}
function stHideProg(el){var e=document.getElementById(el);if(e)e.style.display='none';}
function stLog(msg,type){var e=document.getElementById('stProg');if(e){e.style.display='block';var d=document.createElement('div');d.className='log-'+(type||'info');d.textContent=msg;e.appendChild(d);e.scrollTop=e.scrollHeight;}}

/* Called whenever the shell pushes a new project. */
function stInitOnTabSwitch(){
    if(!currentProject||!tfsUrl) return;
    var lbl=document.getElementById('stProjLbl');
    if(lbl) lbl.textContent=currentProject;
    if(ST_PROJ!==currentProject){
        ST_PROJ=currentProject;
        stOnProjChange();
    }
}

function stOnProjChange(){
    ST_PROJ=currentProject;
    if(!ST_PROJ||!tfsUrl||!hdrs) return;
    var dd=document.getElementById('stTeamDD');
    dd.innerHTML='<option>Loading…</option>';
    stGet(tfsUrl+'/_apis/projects/'+encodeURIComponent(ST_PROJ)+'/teams?api-version=5.0')
        .then(function(d){
            var list=(d.value||[]).sort(function(a,b){return a.name.localeCompare(b.name)});
            dd.innerHTML='<option value="">— Select Team —</option>'+
                list.map(function(t){return'<option value="'+stEsc(t.name)+'">'+stEsc(t.name)+'</option>'}).join('');
        }).catch(function(e){dd.innerHTML='<option>Failed</option>';});
}

function stOnTeamChange(){
    ST_TEAM=document.getElementById('stTeamDD').value;
    stSaveTeam();
    if(!ST_TEAM) return;
    var dd=document.getElementById('stIterDD');
    dd.innerHTML='<option>Loading…</option>';
    stGet(tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/'+encodeURIComponent(ST_TEAM)+'/_apis/work/teamsettings/iterations?api-version=5.0')
        .then(function(d){
            var list=(d.value||[]).sort(function(a,b){
                var sa=a.attributes&&a.attributes.startDate?new Date(a.attributes.startDate):null;
                var sb=b.attributes&&b.attributes.startDate?new Date(b.attributes.startDate):null;
                if(!sa&&!sb)return 0; if(!sa)return 1; if(!sb)return -1; return sb-sa;
            });
            dd.innerHTML='<option value="">— Select Iteration —</option>'+
                list.map(function(i){
                    var tf=i.attributes&&i.attributes.timeFrame;
                    var lbl=i.name+(tf==='current'?' ★':tf==='future'?' →':'');
                    return'<option value="'+stEsc(i.name)+'"'+(tf==='current'?' selected':'')+'>'+stEsc(lbl)+'</option>';
                }).join('');
            stSyncIterFromShell();
            stBuildLink();
        }).catch(function(e){dd.innerHTML='<option>Failed</option>';});
}

function stBuildLink(){
    ST_ITER=document.getElementById('stIterDD').value;
    var pre=document.getElementById('stLinkPreview');
    if(ST_PROJ&&ST_TEAM&&ST_ITER){
        var link=tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/_sprints/backlog/'+encodeURIComponent(ST_TEAM)+'/'+encodeURIComponent(ST_PROJ)+'/'+encodeURIComponent(ST_ITER);
        pre.innerHTML='🔗 <a href="'+link+'" target="_blank" style="color:var(--acc);font-size:.65rem;">'+link+'</a>';
    } else {
        pre.innerHTML='<span style="color:var(--tm);font-size:.65rem;">Select project, team and iteration to load sprint</span>';
    }
}

function stGoBack(){
    stViewMode('setup');
    stData=null; stCapData={}; stTeamDaysOff=[];
}
/* 'setup' = team / sprint picker · 'dash' = the loaded sprint. */
function stViewMode(m){
    var on=(m==='dash');
    document.getElementById('stSetup').style.display=on?'none':'block';
    document.getElementById('stDashHead').style.display=on?'block':'none';
    document.getElementById('stDash').style.display=on?'flex':'none';
}

function stSwSub(t){
    stCurSub=t;
    document.getElementById('stTabSum').className='sub-tab'+(t==='summary'?' active':'');
    document.getElementById('stTabDay').className='sub-tab'+(t==='daily'?' active':'');
    document.getElementById('stSummaryView').style.display=t==='summary'?'block':'none';
    document.getElementById('stDailyView').style.display=t==='daily'?'block':'none';
}

async function doStLoad(){
    ST_PROJ=currentProject;
    ST_TEAM=document.getElementById('stTeamDD').value;
    ST_ITER=document.getElementById('stIterDD').value;
    if(!ST_PROJ||!ST_TEAM||!ST_ITER){showToast('❌ Select project, team and iteration','err');return;}
    if(!tfsUrl||!hdrs){showToast('❌ Connect a project first','err');return;}

    var progEl='stProg'; var isDash=document.getElementById('stDash').style.display!=='none';
    if(isDash) progEl='stDashProg';

    document.getElementById(progEl).innerHTML='';
    document.getElementById(progEl).style.display='block';
    stData=null; stCapData={}; stTeamDaysOff=[];

    QAChild.busy(true);

    try{
        // Get team area paths for WIQL filter
        stShowProg('Fetching team areas…',progEl);
        var tfData=await stGet(tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/'+encodeURIComponent(ST_TEAM)+'/_apis/work/teamsettings/teamfieldvalues?api-version=5.0').catch(()=>({values:[]}));
        var aps=(tfData.values||[]).map(function(v){return v.value;});
        var af=aps.length?' AND ('+aps.map(function(ap){return"[System.AreaPath] UNDER '"+ap+"'"}).join(' OR ')+')':'';

        // WIQL
        stShowProg('Querying '+ST_ITER+' items…',progEl);
        var q="SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '"+ST_PROJ+"' AND [System.IterationPath] UNDER '"+ST_PROJ+"\\"+ST_ITER+"'"+af+" ORDER BY [System.AssignedTo]";
        var wiRes=await fetch(tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/_apis/wit/wiql?api-version=5.0',{method:'POST',headers:hdrs,cache:'no-store',body:JSON.stringify({query:q})});
        if(!wiRes.ok) throw new Error('WIQL '+wiRes.status);
        var ids=((await wiRes.json()).workItems||[]).map(function(w){return w.id});
        if(!ids.length) throw new Error('No items found for '+ST_ITER+' (team: '+ST_TEAM+')');

        // Fetch items
        stShowProg('Fetching '+ids.length+' items…',progEl);
        var items=[]; var bats=[];
        for(var i=0;i<ids.length;i+=200) bats.push(ids.slice(i,i+200));
        await Promise.all(bats.map(function(b){
            return stGet(tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/_apis/wit/workitems?ids='+b.join(',')+'&$expand=all&api-version=5.0')
                .then(function(r){items=items.concat(r.value||[]);});
        }));

        // Exclude tasks tagged "Bug/Maintenance" from the sprint tracker.
        // Parent/requirement items are kept (needed for parent lookups); only
        // task-level items carrying the tag are dropped.
        var stReqTypes=['requirement','user story','product backlog item','feature','epic'];
        var stHasBugMaint=function(f){
            return String((f&&f['System.Tags'])||'').split(';').some(function(tg){
                return tg.trim().toLowerCase()==='bug/maintenance';
            });
        };
        var stExcluded=0;
        items=items.filter(function(it){
            var f=it.fields||{};
            var isReq=stReqTypes.indexOf(((f['System.WorkItemType'])||'').toLowerCase())>-1;
            if(!isReq&&stHasBugMaint(f)){stExcluded++;return false;}
            return true;
        });
        if(stExcluded) showToast('🚫 Skipped '+stExcluded+' Bug/Maintenance task'+(stExcluded!==1?'s':''),'info');

        // Sprint dates + capacity
        stShowProg('Loading capacity…',progEl);
        var iterList=await stGet(tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/'+encodeURIComponent(ST_TEAM)+'/_apis/work/teamsettings/iterations?api-version=5.0').catch(()=>({value:[]}));
        var sDays=[], itId=null;
        (iterList.value||[]).forEach(function(v){
            if(v.name===ST_ITER||(v.path&&v.path.indexOf(ST_ITER)>-1)){
                itId=v.id;
                var s=v.attributes&&v.attributes.startDate?v.attributes.startDate:null;
                var e=v.attributes&&v.attributes.finishDate?v.attributes.finishDate:null;
                if(s&&e){var d=new Date(s),end=new Date(e);while(d<=end){if(!stIsWE(d))sDays.push(stDKey(d));d=new Date(d.getTime()+86400000)}}
            }
        });
        if(!sDays.length){var t2=new Date();for(var f=13;f>=0;f--){var fd=new Date(t2.getTime()-f*86400000);if(!stIsWE(fd))sDays.push(stDKey(fd));}}

        if(itId){
            var capRes=await stGet(tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/'+encodeURIComponent(ST_TEAM)+'/_apis/work/teamsettings/iterations/'+itId+'/capacities?api-version=5.0').catch(()=>({value:[]}));
            stCapData={};
            (capRes.value||[]).forEach(function(c){
                var mn=(c.teamMember&&c.teamMember.displayName)||''; if(!mn)return;
                var pd=0; (c.activities||[]).forEach(function(a){pd+=(a.capacityPerDay||0)});
                var dO=[]; (c.daysOff||[]).forEach(function(o){var s=new Date(o.start),e=new Date(o.end);if(!isNaN(s)&&!isNaN(e)){var od=new Date(s);while(od<=e){dO.push(stDKey(od));od=new Date(od.getTime()+86400000)}}});
                stCapData[mn]={capacityPerDay:pd,daysOff:dO};
            });
            var tdoRes=await stGet(tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/'+encodeURIComponent(ST_TEAM)+'/_apis/work/teamsettings/iterations/'+itId+'/teamdaysoff?api-version=5.0').catch(()=>({daysOff:[]}));
            stTeamDaysOff=[];
            (tdoRes.daysOff||[]).forEach(function(o){var s=new Date(o.start),e=new Date(o.end);if(!isNaN(s)&&!isNaN(e)){var od=new Date(s);while(od<=e){stTeamDaysOff.push(stDKey(od));od=new Date(od.getTime()+86400000)}}});
        }

        // Process revisions
        stShowProg('Processing revision history…',progEl);
        var reqTypes=['requirement','user story','product backlog item','feature','epic'];
        var isReqT=function(t){return reqTypes.indexOf((t||'').toLowerCase())>-1};
        var dm={}, sDaysSet=new Set(sDays), allIM={};
        items.forEach(function(it){var f=it.fields||{};allIM[it.id]={title:f['System.Title']||'',type:f['System.WorkItemType']||''};});
        var uItems=items.filter(function(it){var f=it.fields||{};return!isReqT(f['System.WorkItemType']||'')&&(f['Microsoft.VSTS.Scheduling.CompletedWork']||0)>0});
        var done=0;
        function gAN2(f){var a=f['System.AssignedTo'];if(!a)return'Unassigned';if(typeof a==='string')return a;return a.displayName||'Unassigned';}
        function getRA(u){if(!u)return'';if(typeof u==='string')return u;return u.displayName||u.uniqueName||'';}
        await Promise.all(uItems.map(function(item){
            var f=item.fields||{};
            return stGet(tfsUrl+'/'+encodeURIComponent(ST_PROJ)+'/_apis/wit/workitems/'+item.id+'/updates?api-version=5.0').then(function(ur){
                var curAn=gAN2(f);
                (ur.value||[]).forEach(function(u){
                    var atF=u.fields&&u.fields['System.AssignedTo'];
                    if(atF){var nv=atF.newValue;if(nv){curAn=typeof nv==='string'?nv:(nv.displayName||'Unassigned')}else if(nv===null){curAn='Unassigned'}}
                    if(u.rev<=1)return;
                    var cf=u.fields&&u.fields['Microsoft.VSTS.Scheduling.CompletedWork'];
                    if(!cf)return;
                    var cO=parseFloat(cf.oldValue||0)||0, cN=parseFloat(cf.newValue||0)||0;
                    var d=cN-cO; if(d===0)return;
                    var dt=null, chF=u.fields&&u.fields['System.ChangedDate'];
                    if(chF&&chF.newValue)dt=chF.newValue;
                    if(!dt&&u.revisedDate&&u.revisedDate.indexOf('9999')===-1)dt=u.revisedDate;
                    if(!dt)return;
                    var dk=stDKey(dt); if(!sDaysSet.has(dk))return;
                    var rb=getRA(u.revisedBy||u.changedBy||'');
                    var an=curAn;
                    if(!dm[an])dm[an]={};
                    if(!dm[an][dk])dm[an][dk]={completed:0,remaining:0,items:[]};
                    dm[an][dk].completed+=d;
                    var rf=u.fields&&u.fields['Microsoft.VSTS.Scheduling.RemainingWork'];
                    if(rf)dm[an][dk].remaining=parseFloat(rf.newValue||0)||0;
                    var found=false;
                    for(var di=0;di<dm[an][dk].items.length;di++){
                        if(dm[an][dk].items[di].id===item.id){dm[an][dk].items[di].hours+=d;dm[an][dk].items[di].updates.push({ts:dt,by:rb,delta:d});found=true;break;}
                    }
                    if(!found)dm[an][dk].items.push({id:item.id,title:f['System.Title']||'',hours:d,activity:f['Microsoft.VSTS.Common.Activity']||'',type:f['System.WorkItemType']||'Task',updatedBy:[rb],updates:[{ts:dt,by:rb,delta:d}]});
                });
                done++;
            }).catch(function(){done++;});
        }));

        // Build assignee data
        var am={};
        items.forEach(function(it){
            var f=it.fields||{}, an=gAN2(f);
            if(!am[an])am[an]={name:an,tasks:[],totalOriginal:0,totalCompleted:0,totalRemaining:0,daily:{}};
            var t={id:it.id,title:f['System.Title']||'',state:f['System.State']||'',type:f['System.WorkItemType']||'Task',
                originalEst:f['Microsoft.VSTS.Scheduling.OriginalEstimate']||0,
                completed:f['Microsoft.VSTS.Scheduling.CompletedWork']||0,
                remaining:f['Microsoft.VSTS.Scheduling.RemainingWork']||0,
                activity:f['Microsoft.VSTS.Common.Activity']||'',
                discipline:f['Microsoft.VSTS.Common.Discipline']||''};
            am[an].tasks.push(t);
            if(!isReqT(t.type)){am[an].totalOriginal+=t.originalEst;am[an].totalCompleted+=t.completed;am[an].totalRemaining+=t.remaining;}
        });
        Object.keys(dm).forEach(function(dn){if(!am[dn])am[dn]={name:dn,tasks:[],totalOriginal:0,totalCompleted:0,totalRemaining:0,daily:{}};am[dn].daily=dm[dn];});
        var fa=Object.values(am).filter(function(a){return a.tasks.some(function(t){var dl=(t.discipline||'').toLowerCase();return dl.includes('development')||dl.includes('test')});});

        stData={assignees:fa.sort(function(a,b){return a.name.localeCompare(b.name);}),totalItems:items.length,sprintName:ST_ITER,sprintDays:sDays};
        stHideProg(progEl);
        stShowDash();
        showToast('✅ Sprint loaded: '+items.length+' items');
    }catch(e){
        document.getElementById(progEl).innerHTML='<span style="color:#f87171;font-size:.7rem;">❌ '+stEsc(e.message)+'</span>';
        showToast('❌ '+e.message,'err');
    }finally{
        QAChild.busy(false);
    }
}

function stShowDash(){
    stViewMode('dash');
    var d=stData;
    document.getElementById('stDashTitle').innerHTML='<span style="color:var(--acc);">📂 '+stEsc(ST_PROJ)+'</span> · <span style="color:#c4b5fd;">👥 '+stEsc(ST_TEAM)+'</span> · <span style="color:#34d399;">🏃 '+stEsc(d.sprintName)+'</span>';
    document.getElementById('stDashProg').style.display='none';
    var tO=0,tC=0,tR=0;
    d.assignees.forEach(function(a){tO+=a.totalOriginal;tC+=a.totalCompleted;tR+=a.totalRemaining;});
    document.getElementById('stProgPct').textContent=stPct(tC,tO)+'%';
    document.getElementById('stProgBar').style.width=stPct(tC,tO)+'%';
    document.getElementById('stStats').innerHTML=[
        {l:'Members',v:d.assignees.length,c:'var(--acc)'},
        {l:'Estimated',v:tO.toFixed(1)+'h',c:'#c4b5fd'},
        {l:'Completed',v:tC.toFixed(1)+'h',c:'#34d399'},
        {l:'Remaining',v:tR.toFixed(1)+'h',c:'#fbbf24'}
    ].map(function(s){return'<div class="st-stat-card"><div class="st-stat-val" style="color:'+s.c+'">'+stEsc(s.v)+'</div><div class="st-stat-lbl">'+stEsc(s.l)+'</div></div>';}).join('');
    stSumPage=1; stRSum(); stRDaily(); stSwSub(stCurSub); stUpdateColBadge();
}

function stUpdateColBadge(){
    document.getElementById('stColBadge').textContent=stCols.filter(function(c){return c.vis;}).length;
}

function stColRender(col,t){
    if(col.ren) return col.ren(t);
    var v=t[col.key]; return v!==undefined&&v!==null?stEsc(String(v)):'-';
}

function stRSum(){
    var d=stData, visCols=stCols.filter(function(c){return c.vis;}), h='';
    var all=d.assignees||[];
    var totalPages=Math.max(1,Math.ceil(all.length/stSumPageSize));
    if(stSumPage>totalPages)stSumPage=totalPages; if(stSumPage<1)stSumPage=1;
    var stStart=(stSumPage-1)*stSumPageSize;
    var pageA=all.slice(stStart,stStart+stSumPageSize);
    pageA.forEach(function(a,localIdx){
        var idx=stStart+localIdx;   // global index — onclick handlers reference stData.assignees[idx]
        var hue=idx*47, in2=stIni(a.name), p=stPct(a.totalCompleted,a.totalOriginal);
        var rows='', tblId='stTbl_'+idx;
        var thRow=visCols.map(function(c){return'<th'+(c.wide?' style="min-width:180px"':'')+'>'+stEsc(c.label)+'</th>';}).join('');
        a.tasks.forEach(function(t){rows+='<tr>'+visCols.map(function(c){return'<td>'+stColRender(c,t)+'</td>';}).join('')+'</tr>';});
        h+='<div class="st-assignee-card">'+
            '<div class="st-assignee-hdr" onclick="stTogDet('+idx+')">'+
            '<div style="display:flex;align-items:center;gap:8px;">'+
            '<div class="st-avatar" style="background:hsl('+hue+',55%,45%);">'+stEsc(in2)+'</div>'+
            '<div><div style="font-size:.78rem;font-weight:600;">'+stEsc(a.name)+'</div>'+
            '<div style="font-size:.62rem;color:var(--td);">'+a.tasks.length+' items</div></div></div>'+
            '<div style="display:flex;align-items:center;gap:12px;">'+
            '<div style="text-align:right;font-size:.72rem;"><span style="color:#c4b5fd;">'+a.totalOriginal.toFixed(1)+'h</span> / <span style="color:#34d399;font-weight:600;">'+a.totalCompleted.toFixed(1)+'h</span> / <span style="color:#fbbf24;">'+a.totalRemaining.toFixed(1)+'h</span></div>'+
            '<div><div class="st-mini-prog"><div class="st-mini-fill" style="width:'+p+'%;"></div></div><div style="font-size:.58rem;color:var(--td);text-align:center;">'+p+'%</div></div>'+
            '<span id="stArr'+idx+'" style="color:var(--bs);transition:transform .2s;">▾</span>'+
            '</div></div>'+
            '<div id="stDet'+idx+'" style="display:none;border-top:1px solid var(--b);overflow-x:auto;">'+
            '<div style="padding:6px 12px;display:flex;gap:6px;border-bottom:1px solid var(--b);">'+
            '<button class="st-export-btn" onclick="event.stopPropagation();stExportA('+idx+')">📥 CSV</button>'+
            '<button class="st-export-btn" onclick="event.stopPropagation();stCopyA(\''+tblId+'\')">📋 Copy</button></div>'+
            '<table id="'+tblId+'" style="width:100%;border-collapse:collapse;font-size:.7rem;">'+
            '<thead><tr>'+thRow+'</tr></thead><tbody>'+rows+'</tbody></table></div></div>';
    });
    document.getElementById('stSummaryView').innerHTML=h||'<div class="empty-state">No development/test tasks found.</div>';
    var pg=document.getElementById('stSumPager');
    if(pg) pg.innerHTML=all.length?pagerHtml('stSum',all.length,stSumPage,stSumPageSize):'';
}
function stSumGoPage(p){stSumPage=p;stRSum();var w=document.querySelector('.grid-scroll');if(w)w.scrollTop=0;}
function stSumSetPageSize(v){stSumPageSize=parseInt(v)||20;stSumPage=1;stRSum();}

function stRDaily(){
    var d=stData, days=d.sprintDays||[], today=stTKey(), h='';
    h='<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:.7rem;">';
    h+='<thead><tr><th style="min-width:130px;position:sticky;left:0;background:var(--bg2);z-index:2;padding:6px 8px;">Assignee</th>';
    days.forEach(function(dy){
        var isH=stTeamDaysOff.indexOf(dy)>-1;
        h+='<th style="text-align:center;min-width:54px;padding:6px 4px;'+(isH?'background:rgba(239,68,68,.1);':dy===today?'background:rgba(99,102,241,.08);':'')+'">'+
            '<div style="font-size:.6rem;line-height:1.3;">'+
            '<div style="color:'+(isH?'#f87171':'var(--tm)')+';font-weight:600;">'+stFmtD(dy)+'</div>'+
            '<div style="color:var(--td);">'+(isH?'🏖':'')+stDow(dy)+'</div></div></th>';
    });
    h+='<th style="text-align:center;padding:6px 8px;">Total</th></tr></thead><tbody>';
    var totals=new Array(days.length).fill(0), grandTotal=0;
    d.assignees.forEach(function(a,idx){
        var hue=idx*47, in2=stIni(a.name), rt=0, cap=stCapData[a.name];
        h+='<tr><td style="position:sticky;left:0;background:var(--bg2);z-index:1;padding:6px 8px;">'+
            '<div style="display:flex;align-items:center;gap:5px;">'+
            '<div class="st-avatar" style="width:22px;height:22px;font-size:.58rem;background:hsl('+hue+',55%,45%);">'+stEsc(in2)+'</div>'+
            '<span style="font-size:.68rem;font-weight:600;">'+stEsc(a.name)+'</span>'+
            (cap?'<span style="font-size:.58rem;color:var(--td);">'+cap.capacityPerDay+'h</span>':'')+'</div></td>';
        days.forEach(function(dy,j){
            var dd=a.daily&&a.daily[dy], v=dd?(dd.completed||0):0;
            rt+=v; totals[j]+=v;
            var isH=stTeamDaysOff.indexOf(dy)>-1;
            var io=cap&&cap.daysOff&&cap.daysOff.indexOf(dy)>-1;
            var pd=cap?cap.capacityPerDay:0;
            var bg='', tc='var(--td)';
            if(isH&&v>0){bg='background:rgba(239,68,68,.2)';tc='#f87171';}
            else if(io&&v<=0){bg='background:rgba(100,116,139,.15)';tc='var(--td)';}
            else if(io&&v>0){bg='background:rgba(168,85,247,.25)';tc='#c4b5fd';}
            else if(v>0&&pd>0){var r=v/pd;if(r>=1){bg='background:rgba(16,185,129,.3)';tc='#34d399';}else if(r>=.75){bg='background:rgba(234,179,8,.18)';tc='#fbbf24';}else if(r>=.5){bg='background:rgba(249,115,22,.18)';tc='#fb923c';}else{bg='background:rgba(239,68,68,.2)';tc='#f87171';}}
            else if(v>0){bg='background:rgba(16,185,129,.2)';tc='#34d399';}
            var ck=(v>0||io||isH);
            var nameEsc=a.name.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
            var onclk=ck?' onclick="stShowDP(\''+nameEsc+"\','"+dy+"')\"":'';
            h+='<td'+onclk+' style="text-align:center;padding:4px;'+(dy===today?'background:rgba(99,102,241,.08);':bg?bg+';':'')+(ck?'cursor:pointer;':'')+'">'; 
            if(isH&&v<=0)h+='<span style="font-size:.65rem;color:#f87171;">🏖</span>';
            else if(io&&v<=0)h+='<span style="font-size:.65rem;color:var(--td);">🖐</span>';
            else if(v>0)h+='<span style="color:'+tc+';font-weight:700;font-size:.7rem;">'+v.toFixed(1)+'</span>';
            else h+='<span style="color:var(--b);">-</span>';
            h+='</td>';
        });
        grandTotal+=rt;
        h+='<td style="text-align:center;font-weight:700;color:var(--acc);font-size:.72rem;">'+rt.toFixed(1)+'</td></tr>';
    });
    // Totals row
    h+='<tr style="border-top:2px solid var(--b);font-weight:700;background:var(--th-bg);">'+
        '<td style="position:sticky;left:0;background:var(--th-bg);padding:6px 8px;font-size:.68rem;color:var(--tm);">Team Total</td>';
    totals.forEach(function(v,n){
        var isH=stTeamDaysOff.indexOf(days[n])>-1;
        h+='<td style="text-align:center;color:'+(v?'var(--acc)':'var(--b)')+';font-size:.68rem;'+(isH?'background:rgba(239,68,68,.08);':days[n]===today?'background:rgba(99,102,241,.08);':'')+'">'+(v?v.toFixed(1):'-')+'</td>';
    });
    h+='<td style="text-align:center;color:var(--acc);font-size:.78rem;font-weight:700;">'+grandTotal.toFixed(1)+'</td></tr>';
    h+='</tbody></table></div>';
    document.getElementById('stDailyView').innerHTML=h;
}

function stTogDet(i){
    var d=document.getElementById('stDet'+i), a=document.getElementById('stArr'+i);
    if(d.style.display==='none'){d.style.display='block';a.style.transform='rotate(180deg)';}
    else{d.style.display='none';a.style.transform='rotate(0)';}
}

function stShowDP(an,ds){
    if(!stData)return;
    var a=stData.assignees.find(function(x){return x.name===an;});
    if(!a)return;
    var dd=a.daily&&a.daily[ds], items=dd?(dd.items||[]):[], th=dd?dd.completed:0;
    var cap=stCapData[an], io=cap&&cap.daysOff&&cap.daysOff.indexOf(ds)>-1;
    var pd=cap?cap.capacityPerDay:0, up=pd>0?Math.round(th/pd*100):0;
    var isH=stTeamDaysOff.indexOf(ds)>-1;
    document.getElementById('stPopupTitle').innerHTML=
        stEsc(an)+' — <span style="color:var(--acc);">'+stFmtD(ds)+'</span>'+
        (isH?' <span style="color:#f87171;font-size:.65rem;">🏖 HOLIDAY</span>':'')+(io?' <span style="color:#c4b5fd;font-size:.65rem;">🖐 LEAVE</span>':'');
    var h='<div style="display:flex;gap:12px;margin-bottom:10px;padding:8px 10px;background:var(--inp);border-radius:7px;font-size:.7rem;">';
    if(cap)h+='<div><span style="color:var(--td);">Cap:</span> <strong>'+pd+'h</strong></div>';
    h+='<div><span style="color:var(--td);">Logged:</span> <strong style="color:#34d399;">'+th.toFixed(1)+'h</strong></div>';
    if(pd>0)h+='<div><span style="color:var(--td);">Util:</span> <strong style="color:'+(up>=100?'#34d399':up>=75?'#fbbf24':'#f87171')+';">'+up+'%</strong></div>';
    h+='</div>';
    if(!items.length){h+='<div style="color:var(--td);font-size:.72rem;text-align:center;padding:14px;">'+(isH?'Team holiday':io?'On leave':'No hours logged')+'</div>';}
    else{items.forEach(function(it){
        h+='<div style="padding:8px 0;border-bottom:1px solid var(--b);">';
        h+='<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><div><a class="wi-link" href="'+tfsUrl+'/_workitems/edit/'+it.id+'" target="_blank">#'+it.id+'</a> <span style="font-size:.6rem;background:rgba(99,102,241,.15);color:var(--acc);padding:1px 6px;border-radius:4px;">'+stEsc(it.type)+'</span></div><span style="color:'+(it.hours>=0?'#34d399':'#f87171')+';font-weight:700;font-size:.8rem;">'+(it.hours>=0?'+':'')+it.hours.toFixed(1)+'h</span></div>';
        h+='<div style="font-size:.7rem;color:var(--ts);margin-bottom:4px;">'+stEsc(it.title)+'</div>';
        if(it.updates&&it.updates.length){
            h+='<div style="padding:6px 8px;background:var(--inp);border-radius:6px;">';
            it.updates.sort(function(a,b){return new Date(a.ts)-new Date(b.ts);}).forEach(function(u,ui){
                h+='<div style="display:flex;justify-content:space-between;font-size:.65rem;'+(ui>0?'border-top:1px solid var(--b);padding-top:4px;margin-top:4px;':'')+'"><span style="color:var(--td);">🕐 '+stFmtT(u.ts)+' · '+stEsc(u.by)+'</span><span style="color:'+(u.delta>=0?'#34d399':'#f87171')+';font-weight:700;">'+(u.delta>=0?'+':'')+u.delta.toFixed(1)+'h</span></div>';
            });
            h+='</div>';
        }
        h+='</div>';
    });}
    document.getElementById('stPopupBody').innerHTML=h;
    document.getElementById('stPopupOverlay').style.display='flex';
}

function stClosePopup(e){if(e&&e.target&&e.target.id!=='stPopupOverlay')return;document.getElementById('stPopupOverlay').style.display='none';}

function stToggleColCfg(){
    var p=document.getElementById('stColCfgPanel'), o=document.getElementById('stColCfgOverlay');
    var open=p.style.display!=='none';
    p.style.display=open?'none':'block'; o.style.display=open?'none':'block';
    if(!open) stRenderColCfg();
}
function stRenderColCfg(){
    document.getElementById('stColCfgList').innerHTML=stCols.map(function(c,i){
        return'<label style="display:flex;align-items:center;gap:8px;padding:6px 0;cursor:pointer;font-size:.72rem;color:var(--ts);">'+
            '<input type="checkbox" '+(c.vis?'checked':'')+' onchange="stCols['+i+'].vis=this.checked;stUpdateColBadge();" style="accent-color:var(--acc);">'+stEsc(c.label)+'</label>';
    }).join('');
}
function stColSelectAll(v){stCols.forEach(function(c){c.vis=v;});stRenderColCfg();stUpdateColBadge();}
function stColResetDefault(){stCols=JSON.parse(JSON.stringify(stColsDef));stRenderColCfg();stUpdateColBadge();}
function stApplyColCfg(){stToggleColCfg();if(stData)stRSum();}

function stExportA(idx){
    var tbl=document.getElementById('stTbl_'+idx); if(!tbl)return;
    var csv=Array.from(tbl.querySelectorAll('thead th')).map(function(h){return'"'+h.textContent.replace(/"/g,'""').trim()+'"';}).join(',')+'\n';
    tbl.querySelectorAll('tbody tr').forEach(function(r){csv+=Array.from(r.querySelectorAll('td')).map(function(c){return'"'+c.textContent.replace(/"/g,'""').trim()+'"';}).join(',')+'\n';});
    var a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
    a.download='sprint_'+stData.assignees[idx].name.replace(/\s+/g,'_')+'.csv'; a.click();
}
function stCopyA(tblId){
    var tbl=document.getElementById(tblId); if(!tbl)return;
    var txt=Array.from(tbl.querySelectorAll('thead th')).map(function(h){return h.textContent.trim();}).join('\t')+'\n';
    tbl.querySelectorAll('tbody tr').forEach(function(r){txt+=Array.from(r.querySelectorAll('td')).map(function(c){return c.textContent.trim();}).join('\t')+'\n';});
    navigator.clipboard.writeText(txt).then(function(){showToast('✅ Copied!');}).catch(function(){showToast('❌ Copy failed','err');});
}

/* ══ VIEW PLUMBING ═════════════════════════════════════════════════════════ */
/* The team is tracker-specific, so it is remembered per project. */
function stTeamKey(){ return 'st_team_'+(currentProject||''); }
function stSaveTeam(){ try{ localStorage.setItem(stTeamKey(),ST_TEAM||''); }catch(e){} }
function stRestoreTeam(){
    var dd=document.getElementById('stTeamDD');
    var want=null;
    try{ want=localStorage.getItem(stTeamKey()); }catch(e){}
    if(!dd||!want) return false;
    var hit=[].slice.call(dd.options).some(function(o){return o.value===want;});
    if(!hit) return false;
    dd.value=want; ST_TEAM=want; stOnTeamChange();
    return true;
}
/* Follow the Sprint chosen in the master bar when the team exposes it. */
function stSyncIterFromShell(){
    var dd=document.getElementById('stIterDD');
    if(!dd||!selectedIterName) return;
    var hit=[].slice.call(dd.options).filter(function(o){return o.value===selectedIterName;})[0];
    if(hit){ dd.value=selectedIterName; ST_ITER=selectedIterName; }
}

/* ══ SHELL BRIDGE ══════════════════════════════════════════════════════════ */
var _stCtxProj='', _stCtxIter='';
QAChild.onContext(function(c){
    if(c.project!==_stCtxProj){
        _stCtxProj=c.project;
        stGoBack();                 // a different project invalidates the loaded sprint
        stInitOnTabSwitch();
        setTimeout(stRestoreTeam,600);
    }
    if(c.iterName!==_stCtxIter){
        _stCtxIter=c.iterName;
        stSyncIterFromShell();
        stBuildLink();
    }
    var el=document.getElementById('ctxHint');
    if(el) el.innerHTML=selectedIterName
        ? 'Master sprint <b>'+escHtml(selectedIterName)+'</b> — the tracker follows it unless you pick another below.'
        : 'Pick a Sprint in the header, then choose a team.';
});
QAChild.onLoad(function(){ doStLoad(); });

window.addEventListener('DOMContentLoaded',function(){
    QAChild.loadButton('🚀 Load Sprint',true);
    QAChild.ready();
});
