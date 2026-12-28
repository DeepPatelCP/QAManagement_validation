/* BUG RETESTING — CONSTANTS
   Confirmed from the real task created under Bug 1624457 (Task 1634036):
     Title       : "Bug ReTesting : {bugId}: {bug title}"
     Discipline  : Test
     Tags        : "Bug Retesting; Bug/Maintenance"
     Exec Type   : Manual */
const RETEST_DISC   = 'Test';
const RETEST_TAGS   = 'Bug Retesting; Bug/Maintenance';
const RETEST_EXEC   = 'Manual';
const RETEST_LABEL  = 'Bug ReTesting';
/* Build the retest task title from a bug. */
function retestTitle(bug){ return 'Bug ReTesting : '+bug.id+': '+String(bug.title||'').trim(); }
/* Does a task title look like a Bug Retesting task?  (used to disable duplicates) */
function isRetestTitle(title){ return /^\s*bug\s*re-?\s*testing\b/i.test(String(title||'')); }

/* Reference name for the "Task Execution Type" field.
   null = not yet resolved · '' = looked up but not found in this project. */
let EXEC_TYPE_FIELD=null;
const EXEC_TYPE_DISPLAY='Task Execution Type';
async function resolveExecTypeField(){
    if(EXEC_TYPE_FIELD!==null) return EXEC_TYPE_FIELD;
    try{
        const r=await fetch(tfsUrl+'/_apis/wit/fields?api-version=5.0',{headers:hdrs});
        if(r.ok){
            const fl=(await r.json()).value||[];
            const norm=s=>String(s||'').toLowerCase().replace(/\s+/g,'');
            const want=norm(EXEC_TYPE_DISPLAY);
            let m=fl.find(f=>norm(f.name)===want)
                ||fl.find(f=>norm(f.referenceName)==='custom.'+want)
                ||fl.find(f=>norm(f.referenceName).includes('executiontype'));
            EXEC_TYPE_FIELD=m?m.referenceName:'';
        }else{ EXEC_TYPE_FIELD=''; }
    }catch(e){ EXEC_TYPE_FIELD=''; }
    return EXEC_TYPE_FIELD;
}

/* ── ASSIGNEE IDENTITY HELPERS ──
   memberList holds {name, unique, value} — value = "Display Name <uniqueName>"
   so Azure DevOps resolves the exact person even when two share a display name. */
function assignedDisplayName(val){
    if(!val) return '';
    const m=memberList.find(x=>x.value===val);
    if(m) return m.name;
    return String(val).replace(/<[^>]+>/g,'').replace(/^.*\\/,'').trim();
}
/* Build tester <option> markup for a bug: the bug's CREATOR first (the person who
   generated the bug), then every capacity Test member. `selectedVal` pre-selects. */
function testerOptionsHtml(bug,selectedVal){
    const counts={};
    memberList.forEach(m=>{counts[m.name]=(counts[m.name]||0)+1;});
    let html='<option value="">— Unassigned —</option>';
    const creatorVal=bug.createdByValue||'';
    const inCapacity=creatorVal && memberList.some(m=>m.value===creatorVal);
    if(creatorVal && !inCapacity){
        const sel=(creatorVal===selectedVal)?' selected':'';
        html+='<optgroup label="Bug Creator">'+
            '<option value="'+escAttr(creatorVal)+'"'+sel+'>'+escHtml(bug.createdByName)+' (creator)</option>'+
            '</optgroup>';
    }
    html+='<optgroup label="Capacity (Test)">'+
        memberList.map(m=>{
            const dup=counts[m.name]>1 && m.unique;
            let label=dup ? m.name+' ('+m.unique+')' : m.name;
            if(m.value===creatorVal) label+=' (creator)';
            const sel=(m.value===selectedVal)?' selected':'';
            return '<option value="'+escAttr(m.value)+'"'+sel+'>'+escHtml(label)+'</option>';
        }).join('')+
        '</optgroup>';
    return html;
}


/* STATE  (tfsUrl / hdrs / currentProject / selectedIter / selectedArea /
   allIterations / allAreas / memberList come from the shell via core.js) */
let bugs=[], filteredBugs=[];
let bugPage=1, bugPageSize=20;
// bugData[bugId] = { sel:bool, tester:str, completed:number }  // hours logged as Completed Work
let bugData={};
let bugMap={};                // bugId -> bug object
let existingRetest={};        // bugId -> count of OPEN Bug Retesting tasks (informational)
let currentIterationPath='';  // team's active sprint — where every retest task is created
let currentIterationName='';

/* Repeat retests are always allowed — every loaded bug's cell stays selectable. */
function isCellSelectable(bug){ return !!bug; }


async function loadBugs(opts){
    opts=opts||{};
    if(!selectedIter){showToast('❌ Select a sprint first','err');return;}
    const area=selectedArea;
    if(!area){showToast('❌ Select an area first','err');return;}
    showLoading('Loading resolved bugs…');
    try{
        const iterSafe=wiqlEscPath(selectedIter);
        const areaSafe=wiqlEscPath(area);
        let wiql="SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Bug' AND [System.State] = 'Resolved' AND [System.IterationPath] UNDER '"+iterSafe+"'";
        if(areaSafe) wiql+=" AND [System.AreaPath] UNDER '"+areaSafe+"'";
        wiql+=' ORDER BY [System.Id]';
        console.log('[BugMgmt] WIQL:',wiql);

        const wr=await fetch(tfsUrl+'/'+currentProject+'/_apis/wit/wiql?api-version=5.0',{
            method:'POST',headers:{...hdrs,'Content-Type':'application/json'},body:JSON.stringify({query:wiql})
        });
        if(!wr.ok){
            const rt=await wr.text();let msg=rt;
            try{const eb=JSON.parse(rt);msg=eb.message||rt;}catch(e2){}
            showErrorPanel('WIQL '+wr.status,msg+'\n\nQuery:\n'+wiql);
            throw new Error('WIQL '+wr.status+': '+msg.substring(0,150));
        }
        const ids=((await wr.json()).workItems||[]).map(w=>w.id);
        if(!ids.length){
            bugs=[];filteredBugs=[];bugData={};bugMap={};existingRetest={};
            showBugGrid(true);
            renderBugGrid();showToast('ℹ️ No resolved bugs found','warn');return;
        }
        const fields='System.Id,System.Title,System.State,System.IterationPath,System.AreaPath,System.Tags,System.CreatedBy,System.AssignedTo,Microsoft.VSTS.Common.Severity';
        let all=[];
        for(let i=0;i<ids.length;i+=200){
            const batch=ids.slice(i,i+200).join(',');
            const r=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&fields='+fields+'&api-version=5.0',{headers:hdrs});
            if(!r.ok) throw new Error('Detail fetch failed');
            all.push(...((await r.json()).value||[]));
        }
        bugs=all.map(w=>{
            const cb=w.fields['System.CreatedBy']||{};
            const cbName=String((cb.displayName||cb)||'').replace(/<[^>]+>/g,'').trim();
            const cbUnique=(cb.uniqueName||'').trim();
            return {
                id:w.id,
                title:w.fields['System.Title']||'',
                state:w.fields['System.State']||'',
                iter:w.fields['System.IterationPath']||'',
                area:w.fields['System.AreaPath']||'',
                tags:w.fields['System.Tags']||'',
                severity:w.fields['Microsoft.VSTS.Common.Severity']||'',
                createdByName:cbName,
                createdByUnique:cbUnique,
                createdByValue:cbUnique ? (cbName+' <'+cbUnique+'>') : cbName,
                url:tfsUrl+'/_workitems/edit/'+w.id
            };
        });
        bugData={};bugMap={};
        bugs.forEach(b=>{bugData[b.id]={sel:false,tester:b.createdByValue||'',completed:0};bugMap[b.id]=b;});
        showBugGrid(true);
        document.getElementById('bugCountBadge').textContent='— '+bugs.length+' resolved bug'+(bugs.length!==1?'s':'')+' loaded';

        // Resolve the team's active sprint — every retest task is created here
        await resolveCurrentIteration(area);
        updateTargetIterHint();
        // Count OPEN retest tasks already linked to these bugs (informational only)
        await loadExistingRetests(ids);

        filterBugs();
        showToast('✅ Loaded '+bugs.length+' resolved bugs');

        // Load Test-discipline members from sprint capacity for the selected area
        loadMembersFromCapacity(selectedIter, area);
    }catch(e){showToast('❌ '+e.message,'err');}
    finally{hideLoading();}
}

/* EXISTING RETEST TASKS (informational — not a block)
   Finds OPEN Tasks (any iteration) whose title looks like a Bug Retesting task and
   whose parent is one of the loaded bugs, and counts them per bug. Shown as a small
   "N existing" note; the cell stays selectable so a repeat retest can still be added. */
async function loadExistingRetests(bugIds){
    existingRetest={};
    if(!currentProject||!bugIds||!bugIds.length) return;
    try{
        const wiql="SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND [System.State] NOT IN ('Closed','Done','Removed','Completed') AND [System.Title] CONTAINS 'Bug ReTesting'";
        const wr=await fetch(tfsUrl+'/'+currentProject+'/_apis/wit/wiql?api-version=5.0',{
            method:'POST',headers:{...hdrs,'Content-Type':'application/json'},body:JSON.stringify({query:wiql})
        });
        if(!wr.ok){ console.warn('[BugMgmt] existing-retest WIQL '+wr.status); return; }
        const ids=((await wr.json()).workItems||[]).map(w=>w.id);
        if(!ids.length) return;

        const bugIdSet=new Set(bugIds.map(Number));
        for(let i=0;i<ids.length;i+=200){
            const batch=ids.slice(i,i+200).join(',');
            try{
                const rr=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&$expand=relations&api-version=5.0',{headers:hdrs});
                if(!rr.ok) continue;
                ((await rr.json()).value||[]).forEach(w=>{
                    if(!isRetestTitle((w.fields||{})['System.Title']||'')) return;
                    const parentRel=(w.relations||[]).find(rel=>rel.rel==='System.LinkTypes.Hierarchy-Reverse');
                    if(!parentRel) return;
                    const parentId=parseInt(parentRel.url.split('/').pop());
                    if(bugIdSet.has(parentId)) existingRetest[parentId]=(existingRetest[parentId]||0)+1;
                });
            }catch(e2){ console.warn('[BugMgmt] existing-retest relations error:',e2.message); }
        }
        const total=Object.values(existingRetest).reduce((s,n)=>s+n,0);
        if(total) console.log('[BugMgmt] open retest tasks mapped:',total,existingRetest);
    }catch(e){ console.warn('[BugMgmt] loadExistingRetests error:',e.message); }
}

/* RESOLVE CURRENT ITERATION (team's active sprint by date)
   Retest tasks always land in the active sprint. We pick the area's team (same
   area→team match as capacity), then ask team settings for its current iteration
   (?$timeframe=current). The returned .path is a valid System.IterationPath. */
async function resolveCurrentIteration(areaPath){
    currentIterationPath=''; currentIterationName='';
    if(!currentProject) return;
    try{
        const tr=await fetch(tfsUrl+'/_apis/projects/'+currentProject+'/teams?api-version=5.0',{headers:hdrs});
        if(!tr.ok) return;
        const teams=((await tr.json()).value)||[];
        const areaLeaf=(areaPath||'').split('\\').pop().toLowerCase();
        const primary=
            teams.find(t=>t.name.toLowerCase()===areaLeaf) ||
            teams.find(t=>t.name.toLowerCase()===areaLeaf+' team') ||
            teams.find(t=>t.name.toLowerCase()===areaLeaf+'-team') ||
            teams.find(t=>t.name===currentProject||t.name===currentProject+' Team') ||
            teams[0];
        const ordered=[primary,...teams.filter(t=>t!==primary)].filter(Boolean);
        for(const team of ordered){
            try{
                const r=await fetch(tfsUrl+'/'+currentProject+'/'+encodeURIComponent(team.name)+
                    '/_apis/work/teamsettings/iterations?$timeframe=current&api-version=5.0',{headers:hdrs});
                if(!r.ok) continue;
                const arr=((await r.json()).value)||[];
                const cur=arr.find(i=>i&&i.path);
                if(cur){
                    currentIterationPath=cur.path;
                    currentIterationName=cur.name||cur.path.split('\\').pop();
                    console.log('[BugMgmt] active sprint from team',team.name,'→',currentIterationPath);
                    return;
                }
            }catch(e){}
        }
        console.warn('[BugMgmt] No active sprint found — will fall back to each bug’s own iteration.');
        showToast('⚠️ Could not detect the active sprint — retest tasks will use each bug’s iteration','warn');
    }catch(e){ console.warn('[BugMgmt] resolveCurrentIteration error:',e.message); }
}

/* Update the "created in …" hint with the resolved active sprint. */
function updateTargetIterHint(){
    const el=document.getElementById('targetIterHint');
    if(el) el.textContent=currentIterationName||(currentIterationPath?currentIterationPath.split('\\').pop():'each bug’s own sprint');
}

/* CAPACITY MEMBERS (Test discipline) — mirrors Task Management */
async function loadMembersFromCapacity(iterPath, areaPath){
    if(!iterPath||!currentProject) return;
    try{
        const tr=await fetch(tfsUrl+'/_apis/projects/'+currentProject+'/teams?api-version=5.0',{headers:hdrs});
        if(!tr.ok) return;
        const teams=((await tr.json()).value)||[];
        const iterName=iterPath.split('\\').pop();

        async function capacityForTeam(team){
            try{
                const irResp=await fetch(
                    tfsUrl+'/'+currentProject+'/'+encodeURIComponent(team.name)+
                    '/_apis/work/teamsettings/iterations?api-version=5.0',{headers:hdrs});
                if(!irResp.ok) return [];
                const iterData=((await irResp.json()).value)||[];
                const mi=iterData.find(i=>i.path===iterPath||i.name===iterName);
                if(!mi||!mi.id) return [];
                const capResp=await fetch(
                    tfsUrl+'/'+currentProject+'/'+encodeURIComponent(team.name)+
                    '/_apis/work/teamsettings/iterations/'+mi.id+'/capacities?api-version=5.0',{headers:hdrs});
                if(!capResp.ok) return [];
                return ((await capResp.json()).value)||[];
            }catch(e){ return []; }
        }

        const areaLeaf=(areaPath||'').split('\\').pop().toLowerCase();
        const primary=
            teams.find(t=>t.name.toLowerCase()===areaLeaf) ||
            teams.find(t=>t.name.toLowerCase()===areaLeaf+' team') ||
            teams.find(t=>t.name.toLowerCase()===areaLeaf+'-team') ||
            teams.find(t=>t.name===currentProject||t.name===currentProject+' Team') ||
            teams[0];
        const ordered=[primary,...teams.filter(t=>t!==primary)];

        let capData=[];
        for(const team of ordered){
            const items=await capacityForTeam(team);
            if(items.length){ capData=items; console.log('[BugMgmt] Capacity from team:',team.name,'('+items.length+' members)'); break; }
        }
        if(!capData.length){
            console.warn('[BugMgmt] No capacity members found for iteration',iterName);
            showToast('⚠️ No members found in sprint capacity — you can still assign the bug creator','warn');
            memberList=[];
            if(bugGridVisible()&&filteredBugs.length) renderBugGrid();
            return;
        }

        const mapped=capData.map(item=>{
            const tm=item.teamMember||{};
            let name=tm.displayName||'';
            const unique=(tm.uniqueName||'').trim();
            name=name.replace(/<[^>]+>/g,'').trim();
            if(name.includes('\\')){
                const login=name.split('\\').pop();
                name=(login&&!login.includes(' '))
                    ? login.replace(/[._-]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase())
                    : login;
            }
            if(!name) return null;
            const activities=(item.activities||[]).map(a=>String(a.name||'').trim()).filter(Boolean);
            const isTest=activities.some(a=>a.toLowerCase().includes('test'));
            const value=unique ? (name+' <'+unique+'>') : name;
            return {name, unique, value, isTest, activities};
        }).filter(Boolean);

        const seen=new Set();
        const finalMembers=mapped
            .filter(m=>m.isTest)
            .filter(m=>{ if(seen.has(m.value)) return false; seen.add(m.value); return true; })
            .sort((a,b)=>a.name.localeCompare(b.name));

        if(finalMembers.length){
            memberList=finalMembers;
            showToast('✅ '+memberList.length+' Test member'+(memberList.length!==1?'s':'')+' loaded from capacity','ok');
        } else {
            memberList=[];
            console.warn('[BugMgmt] capacity members found but none with a Test activity.');
            showToast('⚠️ '+mapped.length+' member(s) in capacity, none with Test discipline','warn');
        }
        if(bugGridVisible()&&filteredBugs.length) renderBugGrid();
    }catch(e){ console.warn('[BugMgmt] loadMembersFromCapacity error:',e.message); }
}

/* RENDER BUG GRID (same Excel look/logic as Task Management) */
function sevClass(s){
    const l=String(s||'').toLowerCase();
    if(l.includes('1')||l.includes('critical')) return 'b-err';
    if(l.includes('2')||l.includes('high'))     return 'b-err';
    if(l.includes('3')||l.includes('medium'))   return 'b-info';
    return 'b-info';
}
function renderBugGrid(){
    const thead=document.getElementById('bugHead');
    const tbody=document.getElementById('bugBody');
    const empty=document.getElementById('bugEmpty');

    thead.innerHTML='<tr>'+
        '<th class="c-num col-sticky" style="left:0;">#</th>'+
        '<th class="c-id col-sticky" style="left:36px;">Bug ID</th>'+
        '<th class="c-title col-sticky resz" style="left:94px;" data-wvar="--w-bug-title" data-wmin="180" data-wmax="900">Title</th>'+
        '<th class="c-state fitc">State</th>'+
        '<th class="c-tag fitc">Severity</th>'+
        '<th class="c-res fitc">Created By</th>'+
        '<th class="th-vert d-test"><span class="th-vert-inner">Bug ReTesting</span></th>'+
        '</tr>';

    QAGrid.mountResizers(thead);
    if(!filteredBugs.length){
        tbody.innerHTML='';empty.style.display='block';
        renderBugPager();updateSummary();return;
    }
    empty.style.display='none';

    const totalPages=Math.max(1,Math.ceil(filteredBugs.length/bugPageSize));
    if(bugPage>totalPages) bugPage=totalPages;
    if(bugPage<1) bugPage=1;
    const pageStart=(bugPage-1)*bugPageSize;
    const pageBugs=filteredBugs.slice(pageStart,pageStart+bugPageSize);

    tbody.innerHTML=pageBugs.map((b,idx)=>{
        const bd=bugData[b.id]||{sel:false,tester:b.createdByValue||'',completed:0};
        const cnt=existingRetest[b.id]||0;
        const note=cnt>0
            ? `<span title="${cnt} open Bug Retesting task(s) already linked to this bug — you can still add another for a repeat retest" style="display:block;font-size:.5rem;color:#fbbf24;font-weight:700;margin-top:3px;white-space:nowrap;letter-spacing:.02em;">⟳ ${cnt} existing</span>`
            : '';
        const cell=`<td class="tc" id="tc_${b.id}" onclick="toggleCell(${b.id},event)">
                <div class="tc-inner">
                    <input type="checkbox" class="tc-cb" id="cb_${b.id}"
                        onclick="event.stopPropagation()" onchange="onCellChange(${b.id})">
                    ${note}
                    <div class="tc-fields" id="tcf_${b.id}">
                        <div class="mini-sel-wrap">
                            <select class="mini-sel" id="tester_${b.id}" onclick="event.stopPropagation()" title="Tester">${testerOptionsHtml(b,bd.tester)}</select>
                        </div>
                        <input class="mini-inp" type="number" id="est_${b.id}" placeholder="Comp h" min="0" step="0.25"
                            title="Completed Work (hours)" value="${bd.completed||''}"
                            onclick="event.stopPropagation()" onchange="onEstChange(${b.id})">
                    </div>
                </div>
            </td>`;
        return `<tr id="row_${b.id}">
            <td class="cell-num c-num col-sticky" style="left:0;">${pageStart+idx+1}</td>
            <td class="cell-id c-id col-sticky" style="left:36px;"><a href="${b.url}" target="_blank">#${b.id}</a></td>
            <td class="cell-title c-title col-sticky" style="left:94px;" title="${escHtml(b.title)}">${escHtml(b.title)}</td>
            <td class="cell-state fitc"><span class="sp sp-resolved">${escHtml(b.state)}</span></td>
            <td class="cell-tag fitc">${b.severity?('<span class="badge '+sevClass(b.severity)+'" style="font-size:.55rem;padding:2px 7px;">'+escHtml(b.severity)+'</span>'):'<span style="color:var(--td);">—</span>'}</td>
            <td class="cell-res fitc" style="text-align:left;font-size:.66rem;color:var(--ts);white-space:nowrap;">${escHtml(b.createdByName||'—')}</td>
            ${cell}
        </tr>`;
    }).join('');

    // Restore checked state (current page only)
    pageBugs.forEach(b=>syncRow(b.id));
    renderBugPager();
    updateSummary();
}
function renderBugPager(){
    const el=document.getElementById('bugPager');
    if(el) el.innerHTML=filteredBugs.length?pagerHtml('bug',filteredBugs.length,bugPage,bugPageSize):'';
}
function bugGoPage(p){bugPage=p;renderBugGrid();const w=document.querySelector('.grid-scroll');if(w)w.scrollTop=0;}
function bugSetPageSize(v){bugPageSize=parseInt(v)||20;bugPage=1;renderBugGrid();}

/* CELL INTERACTIONS */
function toggleCell(bugId,event){
    const cb=document.getElementById('cb_'+bugId);
    if(!cb) return;
    cb.checked=!cb.checked;
    onCellChange(bugId);
}
function onCellChange(bugId){
    const cb=document.getElementById('cb_'+bugId);
    if(!cb) return;   // exists / disabled rows have no checkbox
    const cell=document.getElementById('tc_'+bugId);
    if(!bugData[bugId]) bugData[bugId]={sel:false,tester:(bugMap[bugId]||{}).createdByValue||'',completed:0};
    bugData[bugId].sel=cb.checked;
    // persist tester/completed-hours currently in the inputs
    const ts=document.getElementById('tester_'+bugId); if(ts) bugData[bugId].tester=ts.value;
    const es=document.getElementById('est_'+bugId);    if(es) bugData[bugId].completed=parseFloat(es.value)||0;
    if(cell) cell.classList.toggle('on',cb.checked);
    updateSummary();
}
function onEstChange(bugId){
    const es=document.getElementById('est_'+bugId);
    if(bugData[bugId]&&es) bugData[bugId].completed=parseFloat(es.value)||0;
    updateSummary();
}
function syncRow(bugId){
    const bd=bugData[bugId]||{sel:false};
    const cb=document.getElementById('cb_'+bugId);
    const cell=document.getElementById('tc_'+bugId);
    if(!cb||!cell) return;
    cb.checked=!!bd.sel;
    cell.classList.toggle('on',!!bd.sel);
    const ts=document.getElementById('tester_'+bugId); if(ts&&bd.tester) ts.value=bd.tester;
    const es=document.getElementById('est_'+bugId);    if(es&&bd.completed) es.value=bd.completed;
}
function selectAllBugs(state){
    filteredBugs.forEach(b=>{
        if(!bugData[b.id]) bugData[b.id]={sel:false,tester:b.createdByValue||'',completed:0};
        bugData[b.id].sel = state ? isCellSelectable(b) : false;
        syncRow(b.id);
    });
    updateSummary();
}
function updateSummary(){
    const n=filteredBugs.filter(b=>(bugData[b.id]||{}).sel).length;
    document.getElementById('smBugs').textContent=filteredBugs.length;
    document.getElementById('smTasks').textContent=n;
}

/* FILTER */
function filterBugs(){
    const q=(document.getElementById('bugSearch')?.value||'').trim().toLowerCase();
    filteredBugs=bugs.filter(b=>{
        if(q && !(b.title.toLowerCase().includes(q)||String(b.id).includes(q)||String(b.createdByName||'').toLowerCase().includes(q))) return false;
        return true;
    });
    bugPage=1;
    renderBugGrid();
}
function refreshBugs(){ loadBugs({silent:true}); }

/* GENERATE — PREVIEW FIRST */
let _pendingTasks=[];
function markTitleEdited(el){ if(el) el.dataset.auto='0'; }

function generateAllTasks(){
    // Persist current inputs
    filteredBugs.forEach(b=>onCellChange(b.id));
    const toProcess=filteredBugs.filter(b=>(bugData[b.id]||{}).sel && isCellSelectable(b));
    if(!toProcess.length){showToast('❌ No bugs selected','err');return;}

    _pendingTasks=toProcess.map(b=>{
        const bd=bugData[b.id]||{};
        const comp=parseFloat(bd.completed)||0;
        return {
            bugId:b.id, bugTitle:b.title, bugArea:b.area,
            iterPath: currentIterationPath || b.iter,   // team's active sprint (fallback: bug's own)
            assignedTo:bd.tester||b.createdByValue||'',
            completed:comp
        };
    });

    const tbody=_pendingTasks.map((t,n)=>{
        const iterShort=t.iterPath.split('\\').pop();
        const bug=bugMap[t.bugId]||{};
        const defaultTitle=retestTitle({id:t.bugId,title:t.bugTitle});
        const atOpts=testerOptionsHtml(bug,t.assignedTo);
        return '<tr>'+
        '<td style="text-align:center;color:var(--td);width:32px;">'+(n+1)+'</td>'+
        '<td style="width:64px;"><a href="'+tfsUrl+'/_workitems/edit/'+t.bugId+'" target="_blank" style="color:var(--acc);font-weight:600;text-decoration:none;">#'+t.bugId+'</a></td>'+
        '<td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="'+escHtml(t.bugTitle)+'">'+escHtml(t.bugTitle)+'</td>'+
        '<td><strong>'+escHtml(RETEST_LABEL)+'</strong></td>'+
        '<td><span class="d-chip d-test">'+escHtml(RETEST_DISC)+'</span></td>'+
        '<td style="white-space:nowrap;">'+RETEST_TAGS.split(';').map(function(tg){return '<span class="tp tp-del" style="margin-right:3px;">'+escHtml(tg.trim())+'</span>';}).join('')+'</td>'+
        '<td style="white-space:nowrap;font-size:.68rem;color:var(--ts);">'+escHtml(RETEST_EXEC)+'</td>'+
        '<td><select class="pv-sel" id="pa_'+n+'">'+atOpts+'</select></td>'+
        '<td><input class="pv-num" type="number" id="pe_'+n+'" value="'+(t.completed||'')+'" placeholder="h" min="0" step="0.25"></td>'+
        '<td style="width:110px;" title="'+escHtml(t.iterPath)+'">'+escHtml(iterShort)+'</td>'+
        '<td style="min-width:260px;"><input class="title-edit" type="text" id="pt_'+n+'" data-auto="1" oninput="markTitleEdited(this)" value="'+escAttr(defaultTitle)+'" title="Click to edit task title"></td>'+
        '</tr>';
    }).join('');

    document.getElementById('previewBody').innerHTML=
        '<div style="overflow-x:auto;">'+
        '<table class="preview-tbl">'+
        '<thead><tr>'+
        '<th style="width:32px;">#</th>'+
        '<th style="width:64px;">Bug ID</th>'+
        '<th>Bug</th>'+
        '<th>Task Type</th>'+
        '<th>Discipline</th>'+
        '<th>Tags</th>'+
        '<th>Exec Type</th>'+
        '<th>Tester <span style="font-weight:400;color:var(--tm);">(edit)</span></th>'+
        '<th style="width:70px;">Completed <span style="font-weight:400;color:var(--tm);">(edit)</span></th>'+
        '<th style="width:110px;">Iteration</th>'+
        '<th>Task Title <span style="font-weight:400;color:var(--tm);">(edit)</span></th>'+
        '</tr></thead>'+
        '<tbody>'+tbody+'</tbody>'+
        '</table></div>';

    document.getElementById('previewStat').innerHTML=
        '<strong>'+_pendingTasks.length+'</strong> Bug Retesting task(s) will be created in <strong>'+escHtml(currentIterationName||(currentIterationPath?currentIterationPath.split('\\').pop():'each bug’s own sprint'))+'</strong>';

    document.getElementById('previewModal').classList.add('open');
}

function closePreview(){
    document.getElementById('previewModal').classList.remove('open');
}

async function confirmGenerate(){
    if(!_pendingTasks.length) return;

    _pendingTasks.forEach((t,n)=>{
        const titleInp=document.getElementById('pt_'+n);
        const atInp=document.getElementById('pa_'+n);
        const estInp=document.getElementById('pe_'+n);
        if(atInp) t.assignedTo=atInp.value||'';
        t.customTitle=(titleInp?.value.trim())||retestTitle({id:t.bugId,title:t.bugTitle});
        const comp=parseFloat(estInp?.value);
        if(!isNaN(comp)&&comp>=0){ t.completed=comp; }
    });

    closePreview();

    const btn=document.getElementById('genAllBtn');
    btn.disabled=true; btn.textContent='⏳ Creating…';

    const logEl=document.getElementById('genLog');
    logEl.innerHTML=''; logEl.classList.add('vis');
    addLog(logEl,'Starting: '+_pendingTasks.length+' Bug Retesting task(s)…','info');

    await resolveExecTypeField();
    if(EXEC_TYPE_FIELD){
        addLog(logEl,'ℹ️ Task Execution Type → field <code>'+escHtml(EXEC_TYPE_FIELD)+'</code> = <em>'+escHtml(RETEST_EXEC)+'</em>','info');
    }else{
        addLog(logEl,'⚠️ Field "'+escHtml(EXEC_TYPE_DISPLAY)+'" not found — tasks will be created WITHOUT it.','warn');
    }

    const banner=document.getElementById('successBanner');
    banner.classList.remove('vis');

    let totalOk=0, totalFail=0;

    for(const t of _pendingTasks){
        try{
            const body=[
                {op:'add',path:'/fields/System.Title',                     value:t.customTitle},
                {op:'add',path:'/fields/System.IterationPath',              value:t.iterPath},
                {op:'add',path:'/fields/System.AreaPath',                   value:t.bugArea},
                {op:'add',path:'/fields/Microsoft.VSTS.Common.Discipline',  value:RETEST_DISC},
                {op:'add',path:'/fields/System.Tags',                       value:RETEST_TAGS},
            ];
            if(EXEC_TYPE_FIELD) body.push({op:'add',path:'/fields/'+EXEC_TYPE_FIELD,value:RETEST_EXEC});
            if(t.assignedTo) body.push({op:'add',path:'/fields/System.AssignedTo',value:t.assignedTo});
            if(t.completed)  body.push({op:'add',path:'/fields/Microsoft.VSTS.Scheduling.CompletedWork',value:t.completed});
            body.push({op:'add',path:'/relations/-',value:{rel:'System.LinkTypes.Hierarchy-Reverse',url:tfsUrl+'/_apis/wit/workitems/'+t.bugId}});

            const res=await fetch(tfsUrl+'/'+currentProject+'/_apis/wit/workitems/$Task?api-version=5.0',
                {method:'POST',headers:{...hdrs,'Content-Type':'application/json-patch+json'},body:JSON.stringify(body)});
            if(!res.ok){const tx=await res.text();throw new Error('HTTP '+res.status+': '+tx.substring(0,120));}
            const rd2=await res.json();
            totalOk++;
            addLog(logEl,'✅ <a href="'+tfsUrl+'/_workitems/edit/'+rd2.id+'" target="_blank" style="color:#34d399;">#'+rd2.id+'</a> — <em>'+escHtml(t.customTitle)+'</em>','ok');
        }catch(e){
            totalFail++;
            addLog(logEl,'❌ Bug #'+t.bugId+': '+escHtml(e.message),'err');
        }
    }

    addLog(logEl,'── Done: '+totalOk+' created, '+totalFail+' failed ──',totalFail>0?'warn':'info');

    if(totalFail===0){
        banner.innerHTML='🎉 Successfully created <strong>'+totalOk+'</strong> Bug Retesting task'+(totalOk!==1?'s':'')+' — all added to TFS!';
        banner.style.color='#34d399';banner.style.borderColor='rgba(16,185,129,.4)';banner.style.background='rgba(16,185,129,.12)';
    } else {
        banner.innerHTML='⚠️ <strong>'+totalOk+'</strong> created, <strong>'+totalFail+'</strong> failed — check the log above.';
        banner.style.color='#fbbf24';banner.style.borderColor='rgba(245,158,11,.4)';banner.style.background='rgba(245,158,11,.1)';
    }
    banner.classList.add('vis');
    banner.scrollIntoView({behavior:'smooth',block:'nearest'});

    showToast(totalFail===0?'🎉 '+totalOk+' retest task(s) created!':'⚠️ '+totalOk+' ok / '+totalFail+' failed',totalFail>0?'warn':'ok');
    btn.disabled=false; btn.textContent='⚡ Generate Retesting Tasks';

    // Reload so just-created retest tasks now render as "✓ exists" (disabled)
    if(totalOk>0){ loadBugs({silent:true}); }
}

function addLog(el,msg,type){
    const cls={ok:'log-ok',err:'log-err',info:'log-info',warn:'log-warn'}[type]||'log-info';
    const d=document.createElement('div');d.className=cls;d.innerHTML=msg;
    el.appendChild(d);el.scrollTop=el.scrollHeight;
}

/* SHARED HELPERS (mirrors Task Management) */

/* ══ VIEW PLUMBING ═════════════════════════════════════════════════════════ */
function showBugGrid(on){
    const g=document.getElementById('bugScreen'); if(g) g.style.display=on?'flex':'none';
    const i=document.getElementById('bugIdle');   if(i) i.style.display=on?'none':'block';
}
function bugGridVisible(){
    const g=document.getElementById('bugScreen');
    return !!g && g.style.display!=='none';
}
/* Sprint / Area changed in the shell — the loaded bugs no longer describe it. */
function resetLoadedBugs(){
    bugs=[];filteredBugs=[];bugData={};bugMap={};existingRetest={};
    memberList=[];bugPage=1;
    const b=document.getElementById('bugBody');  if(b) b.innerHTML='';
    const pg=document.getElementById('bugPager');if(pg) pg.innerHTML='';
    const banner=document.getElementById('successBanner'); if(banner) banner.classList.remove('vis');
    const log=document.getElementById('genLog'); if(log){ log.classList.remove('vis'); log.innerHTML=''; }
    showBugGrid(false);
    updateSummary();
}

/* ══ SHELL BRIDGE ══════════════════════════════════════════════════════════ */
let _ctxKey='';
QAChild.onContext(function(c){
    const key=[c.project,c.iter,c.area].join('|');
    if(_ctxKey && key!==_ctxKey) resetLoadedBugs();
    _ctxKey=key;
    const el=document.getElementById('ctxHint');
    if(el) el.innerHTML=selectedIter
        ? `Sprint <b>${escHtml(pathLeaf(selectedIter))}</b> · Area <b>${escHtml(selectedArea?pathLeaf(selectedArea):'— none selected —')}</b>`
        : 'Select a Sprint and Area in the header, then press Load.';
});
QAChild.onLoad(function(){ loadBugs(); });

window.addEventListener('DOMContentLoaded',function(){
    QAChild.loadButton('🐞 Load Resolved Bugs',true);
    QAChild.ready();
});
