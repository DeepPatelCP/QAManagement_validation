
/* TASK LIST (Tab 2) */
let allTasks=[], filteredTasks=[];
// parentMap: taskId → {reqId, reqTitle, reqUrl, featId, featTitle, featUrl}
let taskParentInfo={};
let tlPage=1, tlPageSize=20;   // Task List pagination

async function loadTaskList(){
    // Driven by the shared Sprint & Area header (same selection as Create Tasks).
    const iterPath=selectedIter;
    const areaPath=selectedArea;
    if(!iterPath||!currentProject){showToast('❌ Connect a project and select a sprint first','err');return;}

    // Hide idle placeholder; it only shows before the first explicit load
    const idleEl=document.getElementById('taskListIdle');
    if(idleEl) idleEl.style.display='none';

    showLoading('Loading tasks…');
    try{
        const wiqlEsc=s=>s.replace(/^\\/,'').replace(/\\Iteration\\/i,'\\').replace(/\\Area\\/i,'\\').replace(/'/g,"''");
        const iterSafe=wiqlEsc(iterPath);
        const areaSafe=areaPath?wiqlEsc(areaPath):'';

        let wiql="SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND [System.IterationPath] UNDER '"+iterSafe+"'";
        if(areaSafe) wiql+=" AND [System.AreaPath] UNDER '"+areaSafe+"'";
        wiql+=' ORDER BY [System.Id]';

        console.log('[TaskList] iterPath raw:', iterPath);
        console.log('[TaskList] iterSafe:', iterSafe);
        console.log('[TaskList] WIQL:', wiql);

        const wr=await fetch(tfsUrl+'/'+currentProject+'/_apis/wit/wiql?api-version=5.0',{
            method:'POST',headers:{...hdrs,'Content-Type':'application/json'},body:JSON.stringify({query:wiql})
        });
        if(!wr.ok){const rt=await wr.text();let msg=rt;try{const eb=JSON.parse(rt);msg=eb.message||rt;}catch(e2){}
            showErrorPanel('WIQL '+wr.status,msg);throw new Error(msg.substring(0,150));}

        const ids=((await wr.json()).workItems||[]).map(w=>w.id);
        if(!ids.length){
            allTasks=[];filteredTasks=[];taskParentInfo={};
            renderTaskList();
            document.getElementById('taskListEmpty').style.display='block';
            showToast('ℹ️ No tasks found','warn');return;
        }

        // Fetch task details (NO $expand=relations — causes 400 with long field list)
        const fields='System.Id,System.Title,System.State,System.AssignedTo,System.IterationPath,System.AreaPath,Microsoft.VSTS.Common.Discipline,Microsoft.VSTS.Scheduling.OriginalEstimate,Microsoft.VSTS.Scheduling.RemainingWork,Microsoft.VSTS.Scheduling.CompletedWork';
        let all=[];
        for(let i=0;i<ids.length;i+=200){
            const batch=ids.slice(i,i+200).join(',');
            const r=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&fields='+fields+'&api-version=5.0',{headers:hdrs});
            if(!r.ok) throw new Error('Detail fetch failed: '+r.status);
            all.push(...((await r.json()).value||[]));
        }

        // Fetch relations separately (for parent lookup) in batches of 200
        const relMap={};
        for(let i=0;i<ids.length;i+=200){
            const batch=ids.slice(i,i+200).join(',');
            try{
                const rr=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&$expand=relations&api-version=5.0',{headers:hdrs});
                if(rr.ok){
                    ((await rr.json()).value||[]).forEach(w=>{
                        const parentRel=(w.relations||[]).find(r=>r.rel==='System.LinkTypes.Hierarchy-Reverse');
                        if(parentRel) relMap[w.id]=parseInt(parentRel.url.split('/').pop());
                    });
                }
            }catch(e2){ console.warn('[TaskList] relations fetch error:',e2.message); }
        }

        // Build task list using relMap for parent IDs
        allTasks=all.map(w=>{
            const parentId=relMap[w.id]||null;
            return {
                id:       w.id,
                title:    w.fields['System.Title']||'',
                state:    w.fields['System.State']||'',
                disc:     w.fields['Microsoft.VSTS.Common.Discipline']||'',
                assigned: w.fields['System.AssignedTo']?.displayName||w.fields['System.AssignedTo']||'',
                origEst:  w.fields['Microsoft.VSTS.Scheduling.OriginalEstimate']||0,
                remWork:  w.fields['Microsoft.VSTS.Scheduling.RemainingWork']||0,
                compWork: w.fields['Microsoft.VSTS.Scheduling.CompletedWork']||0,
                iter:     w.fields['System.IterationPath']||'',
                area:     w.fields['System.AreaPath']||'',
                url:      tfsUrl+'/_workitems/edit/'+w.id,
                parentId
            };
        });

        // Fetch parent work items (Requirements / Features)
        const parentIds=[...new Set(allTasks.map(t=>t.parentId).filter(Boolean))];
        taskParentInfo={};
        if(parentIds.length){
            const parentFields='System.Id,System.Title,System.WorkItemType';
            let parents=[];
            // Fetch parent fields (no $expand)
            for(let i=0;i<parentIds.length;i+=200){
                const batch=parentIds.slice(i,i+200).join(',');
                try{
                    const pr=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&fields='+parentFields+'&api-version=5.0',{headers:hdrs});
                    if(pr.ok) parents.push(...((await pr.json()).value||[]));
                }catch(e2){}
            }
            // Fetch parent relations separately to find grandparent
            const parentRelMap={};
            for(let i=0;i<parentIds.length;i+=200){
                const batch=parentIds.slice(i,i+200).join(',');
                try{
                    const prr=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&$expand=relations&api-version=5.0',{headers:hdrs});
                    if(prr.ok){
                        ((await prr.json()).value||[]).forEach(w=>{
                            const gpRel=(w.relations||[]).find(r=>r.rel==='System.LinkTypes.Hierarchy-Reverse');
                            if(gpRel) parentRelMap[w.id]=parseInt(gpRel.url.split('/').pop());
                        });
                    }
                }catch(e2){}
            }
            const parentMap=Object.fromEntries(parents.map(p=>[p.id,p]));
            // For each parent, find grandparent (Feature above Requirement)
            const grandParentIds=[...new Set(Object.values(parentRelMap).filter(Boolean))];
            let grandParents=[];
            if(grandParentIds.length){
                for(let i=0;i<grandParentIds.length;i+=200){
                    const batch=grandParentIds.slice(i,i+200).join(',');
                    try{
                        const gr=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&fields='+parentFields+'&api-version=5.0',{headers:hdrs});
                        if(gr.ok) grandParents.push(...((await gr.json()).value||[]));
                    }catch(e2){}
                }
            }
            const gpMap=Object.fromEntries(grandParents.map(g=>[g.id,g]));

            allTasks.forEach(t=>{
                if(!t.parentId) return;
                const p=parentMap[t.parentId];
                if(!p) return;
                const pType=(p.fields['System.WorkItemType']||'').toLowerCase();
                // grandparent via parentRelMap
                const gpId=parentRelMap[t.parentId]||null;
                const gp=gpId?gpMap[gpId]:null;
                const gpType=gp?(gp.fields['System.WorkItemType']||'').toLowerCase():'';

                if(pType.includes('requirement')||pType.includes('user story')){
                    taskParentInfo[t.id]={
                        reqId:p.id, reqTitle:p.fields['System.Title']||'',
                        reqUrl:tfsUrl+'/_workitems/edit/'+p.id,
                        featId:gp?gp.id:null,
                        featTitle:gp?gp.fields['System.Title']||'':'',
                        featUrl:gp?tfsUrl+'/_workitems/edit/'+gp.id:''
                    };
                } else if(pType.includes('feature')||gpType.includes('feature')){
                    taskParentInfo[t.id]={
                        reqId:null,reqTitle:'',reqUrl:'',
                        featId:pType.includes('feature')?p.id:(gp?gp.id:null),
                        featTitle:pType.includes('feature')?p.fields['System.Title']||'':(gp?gp.fields['System.Title']||'':''),
                        featUrl:pType.includes('feature')?tfsUrl+'/_workitems/edit/'+p.id:(gp?tfsUrl+'/_workitems/edit/'+gp.id:'')
                    };
                } else {
                    taskParentInfo[t.id]={reqId:p.id,reqTitle:p.fields['System.Title']||'',
                        reqUrl:tfsUrl+'/_workitems/edit/'+p.id,featId:null,featTitle:'',featUrl:''};
                }
            });
        }

        filteredTasks=[...allTasks];
        tlPage=1;

        // Populate iteration filter — option value = full path, label = last segment
        const iterSet=new Set(allTasks.map(t=>t.iter).filter(Boolean));
        // (Iteration filter dropdown removed — use Sprint select above the table instead)

        const iterShort=iterPath.split('\\').pop();
        const areaShort=areaPath?areaPath.split('\\').pop():'All Areas';
        document.getElementById('taskListBadge').textContent='— '+allTasks.length+' task'+(allTasks.length!==1?'s':'')+' loaded';
        document.getElementById('taskListContext').textContent=iterShort+' · '+areaShort;

        renderTaskList();
        showToast('✅ Loaded '+allTasks.length+' tasks');
    }catch(e){showToast('❌ '+e.message,'err');}
    finally{hideLoading();}
}

function renderTaskList(){
    showTaskGrid(true);
    const tbody=document.getElementById('taskListBody');
    const tfoot=document.getElementById('taskListFoot');
    const empty=document.getElementById('taskListEmpty');
    const idle=document.getElementById('taskListIdle');
    // Always hide the idle placeholder once a real render has been triggered
    if(idle) idle.style.display='none';
    if(!filteredTasks.length){tbody.innerHTML='';tfoot.style.display='none';empty.style.display='block';
        ['tlCount','tlOrigEst','tlRemWork','tlCompWork'].forEach(id=>{const el=document.getElementById(id);if(el)el.textContent='0'+(id!=='tlCount'?'h':'');});
        renderTlPager();
        return;
    }
    empty.style.display='none';
    const discCls={'Development':'dp-dev','Test':'dp-test','User Experience':'dp-ux','Analysis':'dp-ana'};
    const stateCls={Active:'sps-active',Closed:'sps-closed',Resolved:'sps-resolved'};

    // Totals span ALL filtered tasks; only the current page is rendered as rows.
    let sumOrig=0,sumRem=0,sumComp=0;
    filteredTasks.forEach(t=>{sumOrig+=t.origEst;sumRem+=t.remWork;sumComp+=t.compWork;});
    const totalPages=Math.max(1,Math.ceil(filteredTasks.length/tlPageSize));
    if(tlPage>totalPages)tlPage=totalPages; if(tlPage<1)tlPage=1;
    const tlStart=(tlPage-1)*tlPageSize;
    const pageTasks=filteredTasks.slice(tlStart,tlStart+tlPageSize);

    tbody.innerHTML=pageTasks.map(t=>{
        const dc=discCls[t.disc]||'dp-oth';
        const sc=stateCls[t.state]||'sps-other';
        const discHtml=t.disc?`<span class="disc-pill ${dc}">${escHtml(t.disc)}</span>`:'<span style="color:var(--td);">—</span>';
        const assignedClean=typeof t.assigned==='object'?(t.assigned?.displayName||''):String(t.assigned||'');
        const iterShort=t.iter.split('\\').pop();
        const areaShort=t.area.split('\\').pop();
        const pi=taskParentInfo[t.id]||{};
        const reqCell=pi.reqId
            ?`<a class="wi-link" href="${pi.reqUrl}" target="_blank">#${pi.reqId}</a> <span style="font-size:.62rem;color:var(--td);" title="${escHtml(pi.reqTitle)}">${escHtml(pi.reqTitle.substring(0,30)+(pi.reqTitle.length>30?'…':''))}</span>`
            :'<span style="color:var(--td);">—</span>';
        const featCell=pi.featId
            ?`<a class="wi-link" href="${pi.featUrl}" target="_blank">#${pi.featId}</a> <span style="font-size:.62rem;color:var(--td);" title="${escHtml(pi.featTitle)}">${escHtml(pi.featTitle.substring(0,28)+(pi.featTitle.length>28?'…':''))}</span>`
            :'<span style="color:var(--td);">—</span>';
        return `<tr>
            <td class="fitc"><a class="wi-link" href="${t.url}" target="_blank">#${t.id}</a></td>
            <td class="tl-title" title="${escHtml(t.title)}">${escHtml(t.title)}</td>
            <td class="fitc">${discHtml}</td>
            <td class="fitc"><span class="state-pill-sm ${sc}">${escHtml(t.state)}</span></td>
            <td class="fitc" style="font-size:.68rem;">${escHtml(assignedClean)||'<span style="color:var(--td);">—</span>'}</td>
            <td class="fitc" style="text-align:center;">${t.origEst||'<span style="color:var(--td);">—</span>'}</td>
            <td class="fitc" style="text-align:center;">${t.remWork||'<span style="color:var(--td);">—</span>'}</td>
            <td class="fitc" style="text-align:center;">${t.compWork||'<span style="color:var(--td);">—</span>'}</td>
            <td class="fitc" style="font-size:.65rem;color:var(--tm);" title="${escHtml(t.iter)}">${escHtml(iterShort)}</td>
            <td class="fitc" style="font-size:.65rem;color:var(--tm);" title="${escHtml(t.area)}">${escHtml(areaShort)}</td>
            <td class="tl-req"  style="font-size:.68rem;">${reqCell}</td>
            <td class="tl-feat" style="font-size:.68rem;">${featCell}</td>
            <td class="tl-spacer"></td>
        </tr>`;
    }).join('');

    // Totals footer
    const fmt=n=>n%1===0?n:n.toFixed(1);
    tfoot.style.display='table-row-group';
    document.getElementById('tfCount').textContent=filteredTasks.length;
    document.getElementById('tfOrig').textContent=fmt(sumOrig)+'h';
    document.getElementById('tfRem').textContent=fmt(sumRem)+'h';
    document.getElementById('tfComp').textContent=fmt(sumComp)+'h';

    // Toolbar stats
    document.getElementById('tlCount').textContent=filteredTasks.length;
    document.getElementById('tlOrigEst').textContent=fmt(sumOrig)+'h';
    document.getElementById('tlRemWork').textContent=fmt(sumRem)+'h';
    document.getElementById('tlCompWork').textContent=fmt(sumComp)+'h';

    renderTlPager();
}
function renderTlPager(){
    const el=document.getElementById('tlPager');
    if(el) el.innerHTML=filteredTasks.length?pagerHtml('tl',filteredTasks.length,tlPage,tlPageSize):'';
}
function tlGoPage(p){tlPage=p;renderTaskList();const w=document.querySelector('.grid-scroll');if(w)w.scrollTop=0;}
function tlSetPageSize(v){tlPageSize=parseInt(v)||20;tlPage=1;renderTaskList();}

function filterTaskList(){
    const q=document.getElementById('taskSearch')?.value.trim().toLowerCase()||'';
    const discF=document.getElementById('tlDiscFilter')?.value||'';
    filteredTasks=allTasks.filter(t=>{
        if(discF&&t.disc!==discF) return false;
        if(q){
            const pi=taskParentInfo[t.id]||{};
            const assignedStr=typeof t.assigned==='object'?(t.assigned?.displayName||''):String(t.assigned||'');
            const searchStr=[t.title,String(t.id),t.disc,assignedStr,
                pi.reqTitle||'',pi.featTitle||'',
                String(pi.reqId||''),String(pi.featId||'')
            ].join(' ').toLowerCase();
            if(!searchStr.includes(q)) return false;
        }
        return true;
    });
    tlPage=1;
    renderTaskList();
}

/* ══ VIEW PLUMBING ═════════════════════════════════════════════════════════ */
/* Swap between the "nothing loaded yet" placeholder and the grid. */
function showTaskGrid(on){
    const g=document.getElementById('tlScreen'); if(g) g.style.display=on?'flex':'none';
    const i=document.getElementById('taskListIdle'); if(i) i.style.display=on?'none':'block';
}
/* Sprint / Area changed in the shell — the loaded rows no longer describe it. */
function resetTaskList(){
    allTasks=[];filteredTasks=[];taskParentInfo={};tlPage=1;
    const b=document.getElementById('taskListBody'); if(b) b.innerHTML='';
    const f=document.getElementById('taskListFoot'); if(f) f.style.display='none';
    const e=document.getElementById('taskListEmpty'); if(e) e.style.display='none';
    const pg=document.getElementById('tlPager'); if(pg) pg.innerHTML='';
    showTaskGrid(false);
}

/* ══ SHELL BRIDGE ══════════════════════════════════════════════════════════ */
let _ctxKey='';
QAChild.onContext(function(c){
    const key=[c.project,c.iter,c.area].join('|');
    if(_ctxKey && key!==_ctxKey) resetTaskList();
    _ctxKey=key;
    const el=document.getElementById('ctxHint');
    if(el) el.innerHTML=selectedIter
        ? `Sprint <b>${escHtml(pathLeaf(selectedIter))}</b> · Area <b>${escHtml(selectedArea?pathLeaf(selectedArea):'all areas')}</b>`
        : 'Select a Sprint in the header, then press Load.';
});
QAChild.onLoad(function(){ loadTaskList(); });

window.addEventListener('DOMContentLoaded',function(){
    QAChild.loadButton('📋 Load Tasks',true);
    QAGrid.mountResizers(document);
    QAChild.ready();
});
