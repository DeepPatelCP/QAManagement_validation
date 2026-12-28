/* TASK TYPES */
/* QA-only standard tasks (mirrors .claude/config/qa-planning-config.json) */
const TASK_TYPES=[
    {name:'TC Generation',         disc:'Test', execType:'AI-Test-Test Case Generation'},
    {name:'TC Review',             disc:'Test', execType:'AI-Test\u2013Test Case Review'},
    // L2 is a multi-task type: one task per chosen Test member (testerPick, like
    // Performance Testing). Titles stay requirement-based ("L2 - {Req title}").
    {name:'L2',                    disc:'Test', testerPick:true},
    {name:'L3',                    disc:'Test'},
    {name:'Test Data Preparation', disc:'Test', execType:'AI-Test-Test Data Preparation'},
    // Regression group — always shown last; these also get the "Regression" tag.
    //   testerPick:true → user chooses which Test members get a task (per-cell picker)
    //   perMember:true  → one task auto-created per Test member
    {name:'PT Regression',         disc:'Test', regression:true, testerPick:true},
    {name:'CA Regression',         disc:'Test', regression:true},
    {name:'Performance Testing',   disc:'Test', regression:true, testerPick:true},
    {name:'Production Testing',     disc:'Test', regression:true},
    {name:'Azure Testing',          disc:'Test', regression:true},
    // ALM group — only applies to requirements tagged "ALM". One task per Test
    // member, tagged "Product; ALM". All other task types are blocked for ALM reqs.
    {name:'ALM',                   disc:'Test', alm:true, perMember:true},
];
/* Reference name for the "Task Execution Type" field.
   null = not yet resolved · '' = looked up but not found in this project.
   Auto-discovered from the project's field list (see resolveExecTypeField). */
let EXEC_TYPE_FIELD=null;
const EXEC_TYPE_DISPLAY='Task Execution Type';
async function resolveExecTypeField(){
    if(EXEC_TYPE_FIELD!==null) return EXEC_TYPE_FIELD;   // cached for this session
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
/* Task Execution Type value for a given task type ("Manual" by default). */
function ttExecType(t){ return (t&&t.execType) ? t.execType : 'Manual'; }
/* Tags applied on task creation:
   - every task gets "Product"
   - ALM tasks additionally get "ALM"
   - regression-group tasks additionally get "Regression" */
function ttTags(t){
    if(t&&t.alm) return 'Product; ALM';
    return t&&t.regression ? 'Product; Regression' : 'Product';
}
/* Join a task-type name to a suffix with " - " (collapses a trailing hyphen). */
function ttJoin(name,suffix){
    const base=String(name||'').trim();
    return base+(base.endsWith('-')?' ':' - ')+suffix;
}
function ttDefaultTitle(ttName,reqTitle){ return ttJoin(ttName,reqTitle); }
/* Regression/ALM tasks are titled by assignee; all others by requirement title. */
function ttTitleForTask(t){
    if(t.regression||t.alm) return ttJoin(t.ttName,assignedDisplayName(t.assignedTo)||'Unassigned');
    return ttJoin(t.ttName,String(t.reqTitle||'').trim());
}

/* ── ASSIGNEE IDENTITY HELPERS ──
   memberList holds {name, unique, value} objects. `value` is what we send to
   System.AssignedTo — "Display Name <uniqueName>" — so Azure DevOps resolves the
   exact person even when two people share a display name (e.g. two "Miral Patel").
   `name` is the clean display name used in task titles. */
function assignedDisplayName(val){
    if(!val) return '';
    const m=memberList.find(x=>x.value===val);
    if(m) return m.name;
    // Fallback: strip "<email>" and any "DOMAIN\" prefix from a raw value.
    return String(val).replace(/<[^>]+>/g,'').replace(/^.*\\/,'').trim();
}
/* Build <option> markup for an assignee dropdown.
   When a display name is shared by 2+ people, the email is appended so the user
   can tell them apart. `selectedVal` pre-selects the matching option. */
function memberOptionsHtml(selectedVal){
    const counts={};
    memberList.forEach(m=>{counts[m.name]=(counts[m.name]||0)+1;});
    return '<option value="">— Unassigned —</option>'+
        memberList.map(m=>{
            const dup=counts[m.name]>1 && m.unique;
            const label=dup ? m.name+' ('+m.unique+')' : m.name;
            const sel=(m.value===selectedVal)?' selected':'';
            return `<option value="${escAttr(m.value)}"${sel}>${escHtml(label)}</option>`;
        }).join('');
}
const DISC_CLS={'Development':'d-dev','Test':'d-test','User Experience':'d-ux','Analysis':'d-ana'};

/* STATE */
let requirements=[], filteredReqs=[];
// reqData[reqId] = { sel:Set<ttIdx>, at:{ttIdx:str}, oe:{}, rw:{}, cw:{}, testers:{} }
let reqData={};
/* A fresh per-requirement selection record. */
function newReqData(){return{sel:new Set(),at:{},oe:{},rw:{},cw:{},testers:{}};}
/* Return reqData[id], creating it on first touch. */
function ensureReqData(id){return reqData[id]||(reqData[id]=newReqData());}
let reqMap={};              // reqId -> requirement object (for quick lookups)
let existingTaskTypes={};   // reqId -> Set(ttIdx) of task types already created (open) this sprint
let existingTaskTesters={};  // reqId -> { ttIdx: Set(identityKey) } — which testers already have an open task (per-tester types)
const _EMPTY_SET=new Set();

/* Tester/member details are fetched from sprint capacity exactly ONCE per
   Sprint+Area selection. _membersKey holds the "iter|area" the current memberList
   was loaded for; a silent reload (after task creation) reuses it and skips the
   capacity call. Cleared by resetLoadedReqs() when Sprint/Area changes. */
let _membersKey='';

/* Requirements grid pagination (Tab 1). */
let reqPage=1, reqPageSize=20;

/* Requirement tags that cause an item to be skipped entirely on load. */
const SKIP_REQ_TAGS=['engineering operations & support'];
function hasSkipTag(tags){
    return String(tags||'').split(';').some(t=>SKIP_REQ_TAGS.includes(t.trim().toLowerCase()));
}

/* Show the grid (and hide the "nothing loaded yet" placeholder), or the reverse. */
function showReqGrid(on){
    const g=document.getElementById('reqScreen'); if(g) g.style.display=on?'flex':'none';
    const i=document.getElementById('reqIdle');   if(i) i.style.display=on?'none':'block';
}
function reqGridVisible(){
    const g=document.getElementById('reqScreen');
    return !!g && g.style.display!=='none';
}

/* Reset everything derived from a Sprint/Area selection. Called when either the
   Sprint or the Area dropdown value changes so stale requirements, selections and
   the cached tester list can't leak across selections. */
function resetLoadedReqs(){
    requirements=[];filteredReqs=[];reqData={};reqMap={};existingTaskTypes={};
    memberList=[];_membersKey='';reqPage=1;
    showReqGrid(false);
    const banner=document.getElementById('successBanner'); if(banner) banner.classList.remove('vis');
    const log=document.getElementById('genLog'); if(log){ log.classList.remove('vis'); log.innerHTML=''; }
}

/* A requirement counts as "Regression" only when it carries the exact tag 'Regression'. */
function isRegressionReq(r){return String((r&&r.tags)||'').split(';').some(t=>t.trim().toLowerCase()==='regression');}
/* A requirement counts as "ALM" when it carries the exact tag 'ALM'. */
function isAlmReq(r){return String((r&&r.tags)||'').split(';').some(t=>t.trim().toLowerCase()==='alm');}

/* Week number from a requirement's tags ("Week 1", "week2", "Wk-3", …), or null
   when none is tagged. Drives the inline week pill and the week-based sort. */
function reqWeekNum(r){
    const m=String((r&&r.tags)||'').match(/\b(?:week|wk)\s*-?\s*(\d{1,3})\b/i);
    return m?parseInt(m[1],10):null;
}
function reqWeekLabel(r){ const n=reqWeekNum(r); return n!=null?('Week '+n):''; }

/* Which task-type family a requirement belongs to. ALM takes precedence over
   Regression, which takes precedence over the normal (delivery) family. */
function reqCategory(r){ if(isAlmReq(r)) return 'alm'; if(isRegressionReq(r)) return 'reg'; return 'normal'; }

/* Is a task type applicable to a requirement of the given category?
   • alm    → ONLY the ALM task type
   • reg    → regression task types (never ALM)
   • normal → everything that isn't regression or ALM */
function ttEligibleFor(tt,cat){
    if(cat==='alm') return !!tt.alm;
    if(cat==='reg') return !!tt.regression && !tt.alm;
    return !tt.regression && !tt.alm;
}

/* Map an existing task's title to a TASK_TYPES index by longest matching prefix.
   Titles follow "{Type} - {Requirement|Person}", so the leading type name identifies it. */
function detectTaskType(title){
    const t=String(title||'').trim().toLowerCase();
    let best=-1,bestLen=-1;
    TASK_TYPES.forEach((tt,i)=>{
        const nm=String(tt.name).replace(/[-\s]+$/,'').trim().toLowerCase();
        if(nm&&t.startsWith(nm)&&nm.length>bestLen){best=i;bestLen=nm.length;}
    });
    return best;
}
/* Index of the ALM task type in TASK_TYPES (-1 if none). */
const ALM_TT_INDEX=TASK_TYPES.findIndex(t=>t&&t.alm);
/* Is this work item an ALM task? Prefix-based detectTaskType() misses ALM tasks
   whose title doesn't lead with "ALM" — e.g. the per-member "Support - ALM
   Activities PI-2026-5 - PI-2026-5_2" tasks. Per the workflow, a task counts as
   ALM when it carries the exact tag "ALM" (case-insensitive) OR its title contains
   the standalone word "ALM" (case-insensitive; \bALM\b so names like "Salman"
   don't false-match). */
function isAlmTaskWorkItem(title,tags){
    const tagHit=String(tags||'').split(';').some(t=>t.trim().toLowerCase()==='alm');
    const titleHit=/\balm\b/i.test(String(title||''));
    return tagHit||titleHit;
}
/* Classify an existing task to a TASK_TYPES index, preferring the robust ALM
   check over the title-prefix heuristic so per-member ALM tasks are always
   attributed to the ALM column (and to their assignee). */
function classifyExistingTask(title,tags){
    if(ALM_TT_INDEX>=0 && isAlmTaskWorkItem(title,tags)) return ALM_TT_INDEX;
    return detectTaskType(title);
}

/* ── PER-TESTER "already generated" matching (PT Regression / ALM) ──
   Existing tasks are matched to capacity members by ASSIGNEE IDENTITY so a task
   that already exists for one tester never blocks generating for the others. */
function assignedIdentityKey(av){
    if(!av) return '';
    if(typeof av==='string'){
        // "Name <unique>", "DOMAIN\login" or a plain display name
        const m=av.match(/<([^>]+)>/);
        if(m) return m[1].trim().toLowerCase();
        return av.replace(/<[^>]+>/g,'').trim().toLowerCase();
    }
    // Azure DevOps identity object
    return String(av.uniqueName||av.displayName||'').trim().toLowerCase();
}
function memberIdentityKeys(m){
    const keys=[];
    if(m&&m.unique) keys.push(String(m.unique).trim().toLowerCase());
    if(m&&m.name)   keys.push(String(m.name).trim().toLowerCase());
    return keys;
}
function existingTesterKeys(reqId,i){
    const m=existingTaskTesters[reqId];
    return (m&&m[i])?m[i]:_EMPTY_SET;
}
/* True if this capacity member already has an open task of type i under the req. */
function testerHasTask(reqId,i,member){
    const keys=existingTesterKeys(reqId,i);
    if(!keys.size||!member) return false;
    return memberIdentityKeys(member).some(k=>keys.has(k));
}
/* How many distinct testers already have an open task of type i under the req. */
function existingTesterCount(reqId,i){
    return existingTesterKeys(reqId,i).size;
}
/* How many CAPACITY members already have an open task of type i under the req.
   Robust ALM detection attributes every ALM child task (incl. non-Test assignees),
   so the "done" pill counts only capacity members to stay meaningful. */
function doneTesterCount(reqId,i){
    return memberList.filter(m=>testerHasTask(reqId,i,m)).length;
}
/* Capacity members who still have NO task of type i — selection-independent, so a
   cell stays workable whenever anyone remains, regardless of the current picker. */
function openTesterSlots(reqId,i){
    return memberList.filter(m=>!testerHasTask(reqId,i,m)).length;
}
/* Capacity members that still need a task of type i for this req.
   perMember → all members; testerPick → the currently-selected testers. */
function missingTesters(reqId,i,tt){
    let candidates;
    if(tt.perMember){
        candidates=memberList;
    }else{
        const sel=effectiveTesters(reqId,i,tt)||[];
        candidates=memberList.filter(m=>sel.includes(m.value));
    }
    return candidates.filter(m=>!testerHasTask(reqId,i,m));
}

/* Whether a requirement×task-type cell can be selected for creation.
   false → the type doesn't match the req's regression state (blank cell),
           or a task of that type already exists (open) this sprint (disabled cell).
   For per-tester types (PT Regression / ALM), the cell stays selectable while
   any tester still needs a task, so the gaps can be filled. */
function isCellSelectable(r,i){
    if(!r) return false;
    const tt=TASK_TYPES[i];
    if(!ttEligibleFor(tt,reqCategory(r))) return false;
    if((existingTaskTypes[r.id]||_EMPTY_SET).has(i)){
        if((tt.testerPick||tt.perMember)&&openTesterSlots(r.id,i)>0) return true;
        return false;
    }
    return true;
}


/* LOAD REQUIREMENTS */
async function loadRequirements(opts){
    opts=opts||{};
    if(!selectedIter){showToast('❌ Select a sprint first','err');return;}
    const area=selectedArea;
    if(!area){showToast('❌ Area Path is required — select an area first','err');return;}
    reqPage=1;
    showLoading('Loading requirements…');
    try{
        const wiqlEsc=s=>s.replace(/^\\/,'').replace(/\\Iteration\\/i,'\\').replace(/\\Area\\/i,'\\').replace(/'/g,"''");
        const iterSafe=wiqlEsc(selectedIter);
        const areaSafe=area?wiqlEsc(area):'';
        let wiql="SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] IN ('Requirement','Change Request') AND [System.IterationPath] UNDER '"+iterSafe+"'";
        if(areaSafe) wiql+=" AND [System.AreaPath] UNDER '"+areaSafe+"'";
        wiql+=' ORDER BY [System.Id]';
        console.log('[TaskCreator] WIQL:',wiql);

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
            requirements=[];filteredReqs=[];reqData={};reqMap={};existingTaskTypes={};
            showReqGrid(true);
            applyReqFilters();showToast('ℹ️ No requirements found','warn');return;
        }
        const fields='System.Id,System.Title,System.State,System.IterationPath,System.AreaPath,System.Tags,System.AssignedTo';
        let all=[];
        for(let i=0;i<ids.length;i+=200){
            const batch=ids.slice(i,i+200).join(',');
            const r=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&fields='+fields+'&api-version=5.0',{headers:hdrs});
            if(!r.ok) throw new Error('Detail fetch failed');
            all.push(...((await r.json()).value||[]));
        }
        requirements=all.map(w=>({
            id:w.id,title:w.fields['System.Title']||'',state:w.fields['System.State']||'',
            iter:w.fields['System.IterationPath']||'',area:w.fields['System.AreaPath']||'',
            tags:w.fields['System.Tags']||'',url:tfsUrl+'/_workitems/edit/'+w.id
        }));
        // Skip items tagged "Engineering operations & Support"
        const _beforeSkip=requirements.length;
        requirements=requirements.filter(r=>!hasSkipTag(r.tags));
        const _skipped=_beforeSkip-requirements.length;
        if(_skipped) console.log('[TC] Skipped '+_skipped+' Engineering operations & Support item(s)');
        reqData={};reqMap={};
        requirements.forEach(r=>{reqData[r.id]=newReqData();reqMap[r.id]=r;});
        buildWeekFilter();
        showReqGrid(true);
        document.getElementById('reqCountBadge').textContent='— '+requirements.length+' requirement'+(requirements.length!==1?'s':'')+' loaded';

        // Detect tasks already created (open) under this sprint so their cells can be disabled
        await loadExistingTasks(selectedIter, area, ids);

        applyReqFilters();
        showToast('✅ Loaded '+requirements.length+' requirements');

        // Load tester details from sprint capacity ONCE per Sprint+Area selection.
        // A silent reload after task creation reuses the cached list (see _membersKey).
        const memKey=selectedIter+'|'+area;
        if(_membersKey!==memKey || !memberList.length){
            _membersKey=memKey;
            loadMembersFromCapacity(selectedIter, area);
        }
    }catch(e){showToast('❌ '+e.message,'err');}
    finally{hideLoading();}
}

/* EXISTING TASKS (for cell disabling)
   Finds open Tasks (not Closed/Done/Removed) under the selected sprint that are
   parented to one of the loaded requirements, then maps each back to its
   requirement + task-type (via title prefix). Populates existingTaskTypes so the
   matching cells render disabled and can't be re-created. */
async function loadExistingTasks(iterPath, area, reqIds){
    existingTaskTypes={};
    existingTaskTesters={};
    if(!iterPath||!currentProject||!reqIds||!reqIds.length) return;
    try{
        const iterSafe=wiqlEscPath(iterPath);
        const areaSafe=area?wiqlEscPath(area):'';
        let wiql="SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND [System.IterationPath] UNDER '"+iterSafe+"' AND [System.State] NOT IN ('Closed','Done','Removed','Completed')";
        if(areaSafe) wiql+=" AND [System.AreaPath] UNDER '"+areaSafe+"'";

        const wr=await fetch(tfsUrl+'/'+currentProject+'/_apis/wit/wiql?api-version=5.0',{
            method:'POST',headers:{...hdrs,'Content-Type':'application/json'},body:JSON.stringify({query:wiql})
        });
        if(!wr.ok){ console.warn('[TC] existing-tasks WIQL '+wr.status); return; }
        const ids=((await wr.json()).workItems||[]).map(w=>w.id);
        if(!ids.length) return;

        const reqIdSet=new Set(reqIds.map(Number));
        // $expand=relations returns fields too, so title + parent come from one call.
        for(let i=0;i<ids.length;i+=200){
            const batch=ids.slice(i,i+200).join(',');
            try{
                const rr=await fetch(tfsUrl+'/_apis/wit/workitems?ids='+batch+'&$expand=relations&api-version=5.0',{headers:hdrs});
                if(!rr.ok) continue;
                ((await rr.json()).value||[]).forEach(w=>{
                    const parentRel=(w.relations||[]).find(rel=>rel.rel==='System.LinkTypes.Hierarchy-Reverse');
                    if(!parentRel) return;
                    const parentId=parseInt(parentRel.url.split('/').pop());
                    if(!reqIdSet.has(parentId)) return;
                    const flds=w.fields||{};
                    const ti=classifyExistingTask(flds['System.Title']||'',flds['System.Tags']||'');
                    if(ti<0) return;
                    if(!existingTaskTypes[parentId]) existingTaskTypes[parentId]=new Set();
                    existingTaskTypes[parentId].add(ti);
                    // Per-tester tracking for PT Regression / ALM (matched by assignee identity)
                    const tt=TASK_TYPES[ti];
                    if(tt&&(tt.testerPick||tt.perMember)){
                        const key=assignedIdentityKey(flds['System.AssignedTo']);
                        if(key){
                            if(!existingTaskTesters[parentId]) existingTaskTesters[parentId]={};
                            if(!existingTaskTesters[parentId][ti]) existingTaskTesters[parentId][ti]=new Set();
                            existingTaskTesters[parentId][ti].add(key);
                        }
                    }
                });
            }catch(e2){ console.warn('[TC] existing-tasks relations error:',e2.message); }
        }
        const n=Object.values(existingTaskTypes).reduce((s,set)=>s+set.size,0);
        if(n) console.log('[TC] existing open tasks mapped:',n,existingTaskTypes);
    }catch(e){ console.warn('[TC] loadExistingTasks error:',e.message); }
}

/* Progress badge for multi-member cells: how many of all QA members already have
   this task (generated / total). Green when complete, accent while some remain. */
function memberCountBadge(done,total){
    const remaining=total-done;
    const color=remaining>0?'var(--acc)':'#34d399';
    const tip=remaining>0?`${done} of ${total} member(s) already have this task — ${remaining} remaining`:`All ${total} member(s) have this task`;
    return `<span class="tc-member-badge" title="${tip}" style="font-size:.52rem;color:${color};font-weight:700;white-space:nowrap;margin-top:1px;">✓ ${done}/${total} members</span>`;
}


/* RENDER EXCEL TABLE */
function renderExcel(){
    const thead=document.getElementById('excelHead');
    const tbody=document.getElementById('excelBody');
    const empty=document.getElementById('reqEmpty');

    // Header — no State / Tags / Result columns
    thead.innerHTML='<tr>'+
        '<th class="c-num col-sticky" style="left:0;">#</th>'+
        '<th class="c-id col-sticky" style="left:36px;">ID</th>'+
        '<th class="c-title col-sticky resz" style="left:94px;" data-wvar="--w-req-title" data-wmin="140" data-wmax="760">Title</th>'+
        TASK_TYPES.map(tt=>`<th class="th-vert ${DISC_CLS[tt.disc]||'d-dev'}">`+
            `<span class="th-vert-inner">${escHtml(tt.name)}</span></th>`).join('')+
        '</tr>';

    QAGrid.mountResizers(thead);
    if(!filteredReqs.length){
        tbody.innerHTML='';empty.style.display='block';
        renderReqPager();updateSummary();return;
    }
    empty.style.display='none';

    // Build member options (area-filtered list) — values carry unique identity
    const memberOpts=memberOptionsHtml('');

    // Pagination — render only the current page slice
    const totalPages=Math.max(1,Math.ceil(filteredReqs.length/reqPageSize));
    if(reqPage>totalPages) reqPage=totalPages;
    if(reqPage<1) reqPage=1;
    const pageStart=(reqPage-1)*reqPageSize;
    const pageReqs=filteredReqs.slice(pageStart,pageStart+reqPageSize);
    const nTesters=memberList.length;

    tbody.innerHTML=pageReqs.map((r,idx)=>{
        // Each task type cell renders in one of three states:
        //   • BLANK    — task type doesn't match the requirement's regression state
        //   • EXISTS   — a task of this type already exists (open) this sprint → disabled
        //   • NORMAL   — selectable: checkbox + (when on) assignee + orig est
        const cat=reqCategory(r);
        const naMsg=cat==='alm'?'tagged ALM — only the ALM task applies':cat==='reg'?'tagged Regression, so only regression tasks apply':'not a Regression / ALM requirement';
        const existSet=existingTaskTypes[r.id]||_EMPTY_SET;
        const tcs=TASK_TYPES.map((tt,i)=>{
            const eligible=ttEligibleFor(tt,cat);
            if(!eligible){
                return `<td class="tc tc-na" title="Not applicable — this requirement is ${naMsg}"><span class="tc-na-dash">▨</span></td>`;
            }
            const perTester=(tt.testerPick||tt.perMember);
            if(existSet.has(i)){
                // Per-tester types stay open while any member still needs a task;
                // everything else (and fully-covered per-tester cells) render disabled.
                const openSlots=perTester?openTesterSlots(r.id,i):0;
                if(!perTester||openSlots===0){
                    return `<td class="tc tc-exists" title="A '${escAttr(tt.name)}' task already exists (open) in this sprint for requirement #${r.id}">
                    <div class="tc-inner">
                        <input type="checkbox" class="tc-cb" disabled checked>
                        <span class="tc-exists-badge">✓ exists</span>
                    </div>
                </td>`;
                }
                // else: partial → fall through to an active cell for the missing testers
            }
            // Three cell layouts:
            //   • testerPick (PT / Performance) → estimate + a per-cell tester picker
            //   • perMember  (ALM)              → estimate + "× N testers" (auto all)
            //   • normal                        → assignee dropdown + estimate
            const perEa=(tt.testerPick||tt.perMember)?'/ea':'';
            const estInp=`<input class="mini-inp" type="number" id="oe_${r.id}_${i}" placeholder="Est h${perEa}" min="0" step="0.5"
                        title="Original Estimate${perEa?' per tester':''} (hours)"
                        onclick="event.stopPropagation()" onchange="setCellOe(${r.id},${i},this.value)">`;
            // Multi-member cells always show a generated/total badge (visible without
            // ticking the checkbox) so progress toward "all members" is clear.
            const doneCount=perTester?doneTesterCount(r.id,i):0;
            const memberBadge=perTester?memberCountBadge(doneCount,nTesters):'';
            let fieldsHtml;
            if(tt.testerPick){
                fieldsHtml=estInp+
                   `<button type="button" class="tc-testers-btn" id="tb_${r.id}_${i}" onclick="openTesterPop(${r.id},${i},event)" title="Choose which members get a task (none selected by default)">👥 <span id="tbn_${r.id}_${i}">${cellTesterCount(r.id,i)}/${nTesters}</span></button>`;
            }else if(tt.perMember){
                fieldsHtml=estInp;
            }else{
                fieldsHtml=`<div class="mini-sel-wrap">
                        <select class="mini-sel" id="at_${r.id}_${i}" onclick="event.stopPropagation()" onchange="setCellAt(${r.id},${i},this.value)" title="Assigned To">${memberOpts}</select>
                   </div>`+estInp;
            }
            return `<td class="tc" id="tc_${r.id}_${i}" onclick="toggleCell(${r.id},${i},event)">
            <div class="tc-inner">
                <input type="checkbox" class="tc-cb" id="cb_${r.id}_${i}"
                    onclick="event.stopPropagation()" onchange="onCellChange(${r.id},${i})">
                ${memberBadge}
                <div class="tc-fields" id="tcf_${r.id}_${i}">
                    ${fieldsHtml}
                </div>
            </div>
        </td>`;
        }).join('');
        return `<tr id="row_${r.id}">
            <td class="cell-num c-num col-sticky" style="left:0;">${pageStart+idx+1}</td>
            <td class="cell-id c-id col-sticky" style="left:36px;"><a href="${r.url}" target="_blank">#${r.id}</a></td>
            <td class="cell-title c-title col-sticky" style="left:94px;" title="${escHtml(r.title)}">${reqWeekLabel(r)?`<span class="wk-badge">${escHtml(reqWeekLabel(r))}</span>`:''}${escHtml(r.title)}</td>
            ${tcs}
        </tr>`;
    }).join('');

    // Restore checked state (current page only)
    pageReqs.forEach(r=>syncRow(r.id));
    QAGrid.mountResizers(thead);
    renderReqPager();
    updateSummary();
}

/* CELL INTERACTIONS */
function toggleCell(reqId,i,event){
    const cb=document.getElementById('cb_'+reqId+'_'+i);
    if(!cb) return;   // blank / disabled (exists) cells have no checkbox
    cb.checked=!cb.checked;
    onCellChange(reqId,i);
}
function onCellChange(reqId,i){
    const cb=document.getElementById('cb_'+reqId+'_'+i);
    const cell=document.getElementById('tc_'+reqId+'_'+i);
    ensureReqData(reqId);
    cb.checked?reqData[reqId].sel.add(i):reqData[reqId].sel.delete(i);
    cell.classList.toggle('on',cb.checked);
    updateSummary();
}
/* Persist per-cell assignee / estimate into reqData so selections survive page
   changes (off-page cells have no DOM inputs). */
function setCellAt(reqId,i,val){
    ensureReqData(reqId);
    reqData[reqId].at[i]=val;
}
function setCellOe(reqId,i,val){
    ensureReqData(reqId);
    reqData[reqId].oe[i]=val;
    updateSummary();
}

/* ── PER-CELL TESTER PICKER (PT Regression / Performance Testing) ──
   The chosen testers for a testerPick cell live on reqData[reqId].testers[i]
   (a Set of member "value" strings). Starts EMPTY — the user explicitly picks who
   gets a task; members who already have one show as checked+disabled in the pop. */
function getCellTesters(reqId,i){
    ensureReqData(reqId);
    if(!(i in reqData[reqId].testers)) reqData[reqId].testers[i]=new Set();
    return reqData[reqId].testers[i];
}
/* Member values that will actually receive a task for this cell. */
function effectiveTesters(reqId,i,tt){
    if(tt.perMember) return memberList.map(m=>m.value);            // ALM → all members
    if(tt.testerPick){
        const rd=reqData[reqId];
        if(rd&&rd.testers&&rd.testers[i]) return [...rd.testers[i]].filter(v=>memberList.some(m=>m.value===v));
        return [];                                                // default: none until the user picks
    }
    return null;
}
/* Count of testers the user has selected for this cell (0 by default). */
function cellTesterCount(reqId,i){
    const rd=reqData[reqId];
    if(rd&&rd.testers&&rd.testers[i]) return [...rd.testers[i]].filter(v=>memberList.some(m=>m.value===v)).length;
    return 0;
}
function updateTesterBtn(reqId,i){
    const el=document.getElementById('tbn_'+reqId+'_'+i);
    if(el) el.textContent=cellTesterCount(reqId,i)+'/'+memberList.length;
}
function testerPopHtml(reqId,i){
    if(!memberList.length) return '<div style="padding:8px 10px;color:#f87171;font-size:.64rem;">No testers loaded</div>';
    const sel=getCellTesters(reqId,i);
    // Testers that already have an open task of this type can't be re-selected.
    const selectable=memberList.filter(m=>!testerHasTask(reqId,i,m));
    const allOn=selectable.length>0&&selectable.every(m=>sel.has(m.value));
    return '<label class="tester-item select-all"><input type="checkbox" '+(allOn?'checked':'')+(selectable.length?'':' disabled')+' onchange="toggleAllTesters('+reqId+','+i+',this.checked)"> Select All</label>'+
        memberList.map(m=>{
            if(testerHasTask(reqId,i,m)){
                return '<label class="tester-item" style="opacity:.55;cursor:default;" title="Already has an open task"><input type="checkbox" checked disabled> '+escHtml(m.name)+' <span style="color:var(--acc);font-size:.55rem;font-weight:700;">✓ has task</span></label>';
            }
            return '<label class="tester-item"><input type="checkbox" value="'+escAttr(m.value)+'" '+(sel.has(m.value)?'checked':'')+' onchange="onTesterToggle('+reqId+','+i+',this.value,this.checked)"> '+escHtml(m.name)+'</label>';
        }).join('');
}
let _testerPop={reqId:null,i:null};
function openTesterPop(reqId,i,ev){
    if(ev) ev.stopPropagation();
    const pop=document.getElementById('testerPop');
    if(_testerPop.reqId===reqId&&_testerPop.i===i&&pop.style.display==='block'){ closeTesterPop(); return; }
    _testerPop={reqId,i};
    pop.innerHTML=testerPopHtml(reqId,i);
    const btn=document.getElementById('tb_'+reqId+'_'+i);
    const r=btn.getBoundingClientRect();
    const pw=210;
    let left=r.left; if(left+pw>window.innerWidth-8) left=window.innerWidth-pw-8; if(left<8) left=8;
    let top=r.bottom+4; if(top+240>window.innerHeight) top=Math.max(8,r.top-244);
    pop.style.left=left+'px'; pop.style.top=top+'px'; pop.style.width=pw+'px'; pop.style.display='block';
}
function closeTesterPop(){const pop=document.getElementById('testerPop');if(pop)pop.style.display='none';_testerPop={reqId:null,i:null};}
function onTesterToggle(reqId,i,val,ch){
    const s=getCellTesters(reqId,i);
    ch?s.add(val):s.delete(val);
    const pop=document.getElementById('testerPop');
    const sa=pop&&pop.querySelector('.select-all input');
    const selectable=memberList.filter(m=>!testerHasTask(reqId,i,m));
    if(sa) sa.checked=selectable.length>0&&selectable.every(m=>s.has(m.value));
    updateTesterBtn(reqId,i); updateSummary();
}
function toggleAllTesters(reqId,i,ch){
    const s=getCellTesters(reqId,i);
    s.clear(); if(ch) memberList.filter(m=>!testerHasTask(reqId,i,m)).forEach(m=>s.add(m.value));
    const pop=document.getElementById('testerPop');
    if(pop&&_testerPop.reqId===reqId&&_testerPop.i===i) pop.innerHTML=testerPopHtml(reqId,i);
    updateTesterBtn(reqId,i); updateSummary();
}
document.addEventListener('click',function(e){
    const pop=document.getElementById('testerPop');
    if(!pop||pop.style.display!=='block') return;
    if(pop.contains(e.target)) return;
    if(e.target.closest&&e.target.closest('.tc-testers-btn')) return;
    closeTesterPop();
});
function syncRow(reqId){
    const rd=reqData[reqId]||newReqData();
    const sel=rd.sel;
    TASK_TYPES.forEach((_,i)=>{
        const cb=document.getElementById('cb_'+reqId+'_'+i);
        const cell=document.getElementById('tc_'+reqId+'_'+i);
        if(!cb||!cell) return;
        cb.checked=sel.has(i);
        cell.classList.toggle('on',sel.has(i));
        // Restore stored assignee / estimate for this rendered cell
        const at=document.getElementById('at_'+reqId+'_'+i);
        if(at && rd.at && rd.at[i]!=null) at.value=rd.at[i];
        const oe=document.getElementById('oe_'+reqId+'_'+i);
        if(oe && rd.oe && rd.oe[i]!=null) oe.value=rd.oe[i];
        if(document.getElementById('tb_'+reqId+'_'+i)) updateTesterBtn(reqId,i);
    });
}
function globalAll(state){
    filteredReqs.forEach(r=>{
        ensureReqData(r.id);
        TASK_TYPES.forEach((_,i)=>{
            if(state){ if(isCellSelectable(r,i)) reqData[r.id].sel.add(i); }
            else reqData[r.id].sel.delete(i);
        });
        syncRow(r.id);
    });
    updateSummary();
}
function globalTT(disc){
    filteredReqs.forEach(r=>{
        ensureReqData(r.id);
        TASK_TYPES.forEach((tt,i)=>{if(tt.disc===disc&&isCellSelectable(r,i)) reqData[r.id].sel.add(i);});
        syncRow(r.id);
    });
    updateSummary();
}
function updateSummary(){
    let reqCount=0,taskCount=0;
    filteredReqs.forEach(r=>{
        const sel=(reqData[r.id]||newReqData()).sel;
        if(sel.size>0) reqCount++;
        sel.forEach(i=>{
            const tt=TASK_TYPES[i]; if(!tt) return;
            if(tt.perMember||tt.testerPick){
                // Count only testers who don't already have a task (matches what gets created)
                const n=missingTesters(r.id,i,tt).length;
                taskCount += n || (memberList.length?0:1);   // fallback: 1 unassigned when no testers loaded
            } else taskCount += 1;
        });
    });
    document.getElementById('smReqs').textContent=reqCount;
    document.getElementById('smTasks').textContent=taskCount;
}


function renderReqPager(){
    const el=document.getElementById('reqPager');
    if(el) el.innerHTML=filteredReqs.length?pagerHtml('req',filteredReqs.length,reqPage,reqPageSize):'';
}
function reqGoPage(p){reqPage=p;renderExcel();const w=document.querySelector('.grid-scroll');if(w)w.scrollTop=0;}
function reqSetPageSize(v){reqPageSize=parseInt(v)||20;reqPage=1;renderExcel();}

/* AREA MEMBERS */
/* LOAD MEMBERS FROM SPRINT CAPACITY PAGE
   Mirrors the exact approach in index.html:
   1. Get all teams for project
   2. Match area last-segment → team name
   3. Fetch team iterations → find iteration ID by name/path
   4. GET /{project}/{team}/_apis/work/teamsettings/iterations/{id}/capacities
   5. Extract teamMember.displayName */
async function loadMembersFromCapacity(iterPath, areaPath){
    if(!iterPath||!currentProject) return;
    try{
        // Step 1: fetch all teams
        const tr=await fetch(tfsUrl+'/_apis/projects/'+currentProject+'/teams?api-version=5.0',{headers:hdrs});
        if(!tr.ok) return;
        const teams=((await tr.json()).value)||[];

        const iterName=iterPath.split('\\').pop();

        // Helper: fetch capacity items for a single team on the selected iteration.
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

        // Step 2: order candidate teams — best area/name match first, then the rest,
        // so an imperfect area→team guess can't leave the dropdown empty.
        const areaLeaf=(areaPath||'').split('\\').pop().toLowerCase();
        const primary=
            teams.find(t=>t.name.toLowerCase()===areaLeaf) ||
            teams.find(t=>t.name.toLowerCase()===areaLeaf+' team') ||
            teams.find(t=>t.name.toLowerCase()===areaLeaf+'-team') ||
            teams.find(t=>t.name===currentProject||t.name===currentProject+' Team') ||
            teams[0];
        const ordered=[primary,...teams.filter(t=>t!==primary)];

        // Step 3: gather capacity, falling back through teams until members are found.
        let capData=[];
        for(const team of ordered){
            const items=await capacityForTeam(team);
            if(items.length){ capData=items; console.log('[TC] Capacity from team:',team.name,'('+items.length+' members)'); break; }
        }
        if(!capData.length){
            console.warn('[TC] No capacity members found in any team for iteration',iterName);
            showToast('⚠️ No members found in sprint capacity','err');
            memberList=[];
            if(reqGridVisible()&&filteredReqs.length) renderExcel();
            return;
        }

        // Step 4: map to identity + read each member's capacity "Activity" (discipline).
        // Azure DevOps stores activities as [{capacityPerDay, name}] — "Testing" is the
        // Test discipline. We keep only members who have a Test activity.
        const mapped=capData.map(item=>{
            const tm=item.teamMember||{};
            let name=tm.displayName||'';
            const unique=(tm.uniqueName||'').trim();
            // Remove email part:  "John Smith <john@corp.com>" → "John Smith"
            name=name.replace(/<[^>]+>/g,'').trim();
            // Remove domain prefix: "DOMAIN\john.smith" → readable name
            if(name.includes('\\')){
                const login=name.split('\\').pop();
                name=(login&&!login.includes(' '))
                    ? login.replace(/[._-]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase())
                    : login;
            }
            if(!name) return null;
            const activities=(item.activities||[]).map(a=>String(a.name||'').trim()).filter(Boolean);
            const isTest=activities.some(a=>a.toLowerCase().includes('test'));
            // value = what we send to System.AssignedTo. Include the unique identifier
            // so Azure DevOps resolves the exact person (handles two "Miral Patel").
            const value=unique ? (name+' <'+unique+'>') : name;
            return {name, unique, value, isTest, activities};
        }).filter(Boolean);

        // Step 5: keep only Test-discipline members, dedupe by identity, sort by name.
        const seen=new Set();
        const finalMembers=mapped
            .filter(m=>m.isTest)
            .filter(m=>{ if(seen.has(m.value)) return false; seen.add(m.value); return true; })
            .sort((a,b)=>a.name.localeCompare(b.name));

        if(finalMembers.length){
            memberList=finalMembers;
            console.log('[TC] Test-discipline members:',memberList);
            showToast('✅ '+memberList.length+' Test member'+(memberList.length!==1?'s':'')+' loaded from capacity','ok');
        } else {
            memberList=[];
            console.warn('[TC] '+mapped.length+' capacity member(s) found, but none have a "Test" activity. Activities seen:',[...new Set(mapped.flatMap(m=>m.activities))]);
            showToast('⚠️ '+mapped.length+' member(s) in capacity, none with Test discipline','err');
        }
        if(reqGridVisible()&&filteredReqs.length) renderExcel();
    }catch(e){ console.warn('[TC] loadMembersFromCapacity error:',e.message); }
}

/* The shell owns Sprint / Area; a change to either invalidates the loaded
   requirements and the cached tester list. */
function onAreaChange(){ resetLoadedReqs(); }


/* GENERATE — PREVIEW FIRST */
let _pendingTasks=[];

/* Mark a preview title as manually edited so it stops auto-following the assignee. */
function markTitleEdited(el){ if(el) el.dataset.auto='0'; }

/* When the assignee dropdown changes in the preview, keep regression-task titles
   in sync (e.g. "PT Regression - Smit Malik") unless the title was hand-edited. */
function onPreviewAssignee(n){
    const t=_pendingTasks[n];
    if(!t) return;
    const sel=document.getElementById('pa_'+n);
    t.assignedTo=sel?sel.value:'';
    if(t.regression||t.alm){
        const ti=document.getElementById('pt_'+n);
        if(ti && ti.dataset.auto!=='0'){ ti.value=ttTitleForTask(t); }
    }
}

/* Is this task type a multi-task (per-tester) type? testerPick → user-chosen Test
   members (L2, PT Regression, Performance Testing); perMember → every Test member
   (ALM). Both create one task per tester; everything else is single-task. */
function isPerTesterType(tt){ return !!(tt && (tt.perMember || tt.testerPick)); }

/* THE common, parameterized task-builder for ONE requirement×task-type cell.
   Single vs multi-task is decided purely by the task type passed in, so every
   task type — L2, ALM, Performance, PT Regression, single types — flows through
   this one path:
     • multi-task (perMember / testerPick) → one task per effective tester,
       skipping any tester who already has an open task of this type (gap-fill);
       if no capacity members are loaded, a single unassigned task is created.
     • single-task → one task with the chosen assignee.
   `base` holds the shared field values; only `assignedTo` differs per task. */
function buildTasksForCell(reqId, i, tt, base, rawAt){
    if(!isPerTesterType(tt)) return [{...base, assignedTo:rawAt||''}];
    let testers=effectiveTesters(reqId,i,tt)||[];
    if((existingTaskTesters[reqId]||{})[i]){
        testers=testers.filter(v=>{
            const m=memberList.find(mm=>mm.value===v);
            return m ? !testerHasTask(reqId,i,m) : true;   // fill gaps only
        });
    }
    if(testers.length) return testers.map(v=>({...base, assignedTo:v}));
    if(!memberList.length) return [{...base, assignedTo:''}];  // no capacity → one unassigned
    return [];   // members loaded but all selected already have a task → nothing to create
}

function generateAllTasks(){
    const toProcess=filteredReqs.filter(r=>(reqData[r.id]||newReqData()).sel.size>0);
    if(!toProcess.length){showToast('❌ No tasks selected','err');return;}

    // Collect preview data. Values come from reqData (persisted across pages),
    // falling back to the DOM inputs for the currently-rendered page.
    _pendingTasks=[];
    for(const req of toProcess){
        const selIdx=[...(reqData[req.id]||newReqData()).sel];
        const rd=reqData[req.id]||{at:{},oe:{}};
        for(const i of selIdx){
            if(!isCellSelectable(req,i)) continue;   // guard: skip gated / already-existing types
            const tt=TASK_TYPES[i];
            const rawAt=(rd.at&&rd.at[i]!=null)?rd.at[i]:((document.getElementById('at_'+req.id+'_'+i)||{}).value||'');
            const rawOe=(rd.oe&&rd.oe[i]!=null)?rd.oe[i]:((document.getElementById('oe_'+req.id+'_'+i)||{}).value||'');
            const origEst=parseFloat(rawOe)||0;
            const base={
                reqId:req.id, reqTitle:req.title, reqIter:req.iter, reqArea:req.area,
                ttIdx:i, ttName:tt.name, disc:tt.disc, regression:!!tt.regression, alm:!!tt.alm, execType:ttExecType(tt),
                origEst,
                remWork:origEst,   // Remaining = Original Estimate
            };
            // Single common path — task type drives single vs per-tester creation.
            _pendingTasks.push(...buildTasksForCell(req.id, i, tt, base, rawAt));
        }
    }

    // A multi-member cell with no one picked (and no single-task cells) yields nothing.
    if(!_pendingTasks.length){showToast('❌ Pick at least one member for the selected multi-member task(s)','err');return;}

    // Build preview table — Assigned To, Orig Est and Title are all editable

    const tbody=_pendingTasks.map((t,n)=>{
        const iterShort=t.reqIter.split('\\').pop();
        const defaultTitle=ttTitleForTask(t);
        // Build member options with current assignedTo pre-selected (by identity)
        const atOpts=memberOptionsHtml(t.assignedTo);
        return '<tr>'+
        '<td style="text-align:center;color:var(--td);width:32px;">'+(n+1)+'</td>'+
        '<td style="width:56px;"><a href="'+tfsUrl+'/_workitems/edit/'+t.reqId+'" target="_blank" style="color:var(--acc);font-weight:600;text-decoration:none;">#'+t.reqId+'</a></td>'+
        '<td style="max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="'+escHtml(t.reqTitle)+'">'+escHtml(t.reqTitle)+'</td>'+
        '<td><strong>'+escHtml(t.ttName)+'</strong></td>'+
        '<td><span class="d-chip '+(DISC_CLS[t.disc]||'d-dev')+'">'+escHtml(t.disc)+'</span></td>'+
        '<td style="white-space:nowrap;">'+ttTags(t).split(';').map(function(tg){return '<span class="tp tp-del" style="margin-right:3px;">'+escHtml(tg.trim())+'</span>';}).join('')+'</td>'+
        '<td style="white-space:nowrap;font-size:.68rem;color:var(--ts);">'+escHtml(t.execType)+'</td>'+
        '<td><select class="pv-sel" id="pa_'+n+'" onchange="onPreviewAssignee('+n+')">'+atOpts+'</select></td>'+
        '<td><input class="pv-num" type="number" id="pe_'+n+'" value="'+(t.origEst||'')+'" placeholder="h" min="0" step="0.5"></td>'+
        '<td style="width:110px;" title="'+escHtml(t.reqIter)+'">'+escHtml(iterShort)+'</td>'+
        '<td style="min-width:240px;"><input class="title-edit" type="text" id="pt_'+n+'" data-auto="1" oninput="markTitleEdited(this)" value="'+escAttr(defaultTitle)+'" title="Click to edit task title"></td>'+
        '</tr>';
    }).join('');

    document.getElementById('previewBody').innerHTML=
        '<div style="overflow-x:auto;">'+
        '<table class="preview-tbl">'+
        '<thead><tr>'+
        '<th style="width:32px;">#</th>'+
        '<th style="width:56px;">Req ID</th>'+
        '<th>Requirement</th>'+
        '<th>Task Type</th>'+
        '<th>Discipline</th>'+
        '<th>Tags</th>'+
        '<th>Exec Type</th>'+
        '<th>Assigned To <span style="font-weight:400;color:var(--tm);">(edit)</span></th>'+
        '<th style="width:70px;">Orig Est <span style="font-weight:400;color:var(--tm);">(edit)</span></th>'+
        '<th style="width:110px;">Iteration</th>'+
        '<th>Task Title <span style="font-weight:400;color:var(--tm);">(edit)</span></th>'+
        '</tr></thead>'+
        '<tbody>'+tbody+'</tbody>'+
        '</table></div>';

    document.getElementById('previewStat').innerHTML=
        '<strong>'+_pendingTasks.length+'</strong> task(s) across <strong>'+toProcess.length+'</strong> requirement(s) will be created';

    document.getElementById('previewModal').classList.add('open');
}

function closePreview(){
    document.getElementById('previewModal').classList.remove('open');
}

async function confirmGenerate(){
    if(!_pendingTasks.length) return;

    // Read all editable fields from preview inputs before closing
    _pendingTasks.forEach((t,n)=>{
        const titleInp=document.getElementById('pt_'+n);
        const atInp=document.getElementById('pa_'+n);
        const estInp=document.getElementById('pe_'+n);
        if(atInp&&atInp.value) t.assignedTo=atInp.value; else if(atInp) t.assignedTo='';
        t.customTitle=(titleInp?.value.trim())||ttTitleForTask(t);
        const est=parseFloat(estInp?.value);
        if(!isNaN(est)&&est>=0){ t.origEst=est; t.remWork=est; }
    });

    closePreview();

    const btn=document.getElementById('genAllBtn');
    btn.disabled=true; btn.textContent='⏳ Creating…';

    const logEl=document.getElementById('genLog');
    logEl.innerHTML=''; logEl.classList.add('vis');
    addLog(logEl,'Starting: '+_pendingTasks.length+' tasks…','info');

    // Resolve the "Task Execution Type" field reference name (auto-discovered).
    await resolveExecTypeField();
    if(EXEC_TYPE_FIELD){
        addLog(logEl,'ℹ️ Task Execution Type → field <code>'+escHtml(EXEC_TYPE_FIELD)+'</code>','info');
    }else{
        addLog(logEl,'⚠️ Field "'+escHtml(EXEC_TYPE_DISPLAY)+'" not found in this project — tasks will be created WITHOUT it.','warn');
    }

    const banner=document.getElementById('successBanner');
    banner.classList.remove('vis');

    // Build the JSON-patch body + POST a single Task; resolves to the created item.
    async function createOneTask(t){
        const body=[
            {op:'add',path:'/fields/System.Title',                    value:t.customTitle},
            {op:'add',path:'/fields/System.IterationPath',             value:t.reqIter},
            {op:'add',path:'/fields/System.AreaPath',                  value:t.reqArea},
            {op:'add',path:'/fields/Microsoft.VSTS.Common.Discipline', value:t.disc},
            {op:'add',path:'/fields/System.Tags',                      value:ttTags(t)},
        ];
        if(EXEC_TYPE_FIELD) body.push({op:'add',path:'/fields/'+EXEC_TYPE_FIELD,value:t.execType});
        if(t.assignedTo) body.push({op:'add',path:'/fields/System.AssignedTo',value:t.assignedTo});
        if(t.origEst)    body.push({op:'add',path:'/fields/Microsoft.VSTS.Scheduling.OriginalEstimate',value:t.origEst});
        if(t.remWork)    body.push({op:'add',path:'/fields/Microsoft.VSTS.Scheduling.RemainingWork',   value:t.remWork});
        body.push({op:'add',path:'/relations/-',value:{rel:'System.LinkTypes.Hierarchy-Reverse',url:tfsUrl+'/_apis/wit/workitems/'+t.reqId}});
        const res=await fetch(tfsUrl+'/'+currentProject+'/_apis/wit/workitems/$Task?api-version=5.0',
            {method:'POST',headers:{...hdrs,'Content-Type':'application/json-patch+json'},body:JSON.stringify(body)});
        if(!res.ok){const tx=await res.text();throw new Error('HTTP '+res.status+': '+tx.substring(0,100));}
        return await res.json();
    }

    // Process in batches so Azure DevOps isn't overwhelmed; loader + log give a live feed.
    const BATCH_SIZE=5;
    const total=_pendingTasks.length;
    const batchCount=Math.ceil(total/BATCH_SIZE);
    let totalOk=0, totalFail=0, processed=0;
    showGenLoader(total);

    for(let b=0;b<total;b+=BATCH_SIZE){
        const slice=_pendingTasks.slice(b,b+BATCH_SIZE);
        const batchNo=Math.floor(b/BATCH_SIZE)+1;
        updateGenLoader(processed,total,'Creating batch '+batchNo+' of '+batchCount+'…');
        const results=await Promise.all(slice.map(t=>
            createOneTask(t).then(rd2=>({ok:true,t,id:rd2.id})).catch(e=>({ok:false,t,err:e.message}))
        ));
        results.forEach(r=>{
            processed++;
            if(r.ok){ totalOk++; addLog(logEl,'✅ <a href="'+tfsUrl+'/_workitems/edit/'+r.id+'" target="_blank" style="color:#34d399;">#'+r.id+'</a> — <em>'+escHtml(r.t.customTitle)+'</em>','ok'); }
            else{ totalFail++; addLog(logEl,'❌ <em>'+escHtml(r.t.customTitle)+'</em> → Req #'+r.t.reqId+': '+escHtml(r.err),'err'); }
        });
        updateGenLoader(processed,total,'Created '+totalOk+' · '+totalFail+' failed — batch '+batchNo+'/'+batchCount);
        if(b+BATCH_SIZE<total) await new Promise(res=>setTimeout(res,150));   // brief pause between batches
    }

    hideGenLoader();
    addLog(logEl,'── Done: '+totalOk+' created, '+totalFail+' failed ──',totalFail>0?'warn':'info');

    // Success / partial banner
    if(totalFail===0){
        banner.innerHTML='🎉 Successfully created <strong>'+totalOk+'</strong> task'+( totalOk!==1?'s':'')+' — all tasks have been added to TFS!';
        banner.style.color='#34d399';banner.style.borderColor='rgba(16,185,129,.4)';banner.style.background='rgba(16,185,129,.12)';
    } else {
        banner.innerHTML='⚠️ <strong>'+totalOk+'</strong> task'+(totalOk!==1?'s':'')+' created, <strong>'+totalFail+'</strong> failed — check the log above for details.';
        banner.style.color='#fbbf24';banner.style.borderColor='rgba(245,158,11,.4)';banner.style.background='rgba(245,158,11,.1)';
    }
    banner.classList.add('vis');
    banner.scrollIntoView({behavior:'smooth',block:'nearest'});

    showToast(totalFail===0?'🎉 '+totalOk+' tasks created successfully!':'⚠️ '+totalOk+' ok / '+totalFail+' failed',totalFail>0?'warn':'ok');
    btn.disabled=false; btn.textContent='⚡ Generate All Tasks';

    // Reload so just-created tasks now render as "✓ exists" (disabled) and the
    // selection resets — keeps the active deliverable filter / search in place.
    if(totalOk>0){ loadRequirements({silent:true}); }
    else{
        reqData={};
        requirements.forEach(r=>{reqData[r.id]=newReqData();reqMap[r.id]=r;});
        applyReqFilters();
    }
}

function addLog(el,msg,type){
    const cls={ok:'log-ok',err:'log-err',info:'log-info',warn:'log-warn'}[type]||'log-info';
    const d=document.createElement('div');d.className=cls;d.innerHTML=msg;
    el.appendChild(d);el.scrollTop=el.scrollHeight;
}

/* ── GENERATION LOADER (inline, non-blocking so the live log stays visible) ── */
function showGenLoader(total){
    const l=document.getElementById('genLoader'); if(!l) return;
    l.classList.add('vis');
    updateGenLoader(0,total,'Preparing '+total+' task'+(total!==1?'s':'')+'…');
    l.scrollIntoView({behavior:'smooth',block:'nearest'});
}
function updateGenLoader(done,total,label){
    const txt=document.getElementById('genLoaderTxt');
    const sub=document.getElementById('genLoaderSub');
    const bar=document.getElementById('genLoaderBar');
    const pct=total?Math.round(done/total*100):0;
    if(txt) txt.textContent=label||('Creating tasks… '+done+'/'+total);
    if(sub) sub.textContent=done+' of '+total+' processed · '+pct+'%';
    if(bar) bar.style.width=pct+'%';
}
function hideGenLoader(){const l=document.getElementById('genLoader');if(l)l.classList.remove('vis');}

/* FILTER */
/* Apply the search box + deliverable-type multiselect to `requirements`,
   then re-render. Deliverable matching is EXACT (whole-tag), case-insensitive. */
function applyReqFilters(){
    const q=(document.getElementById('reqSearch')?.value||'').trim().toLowerCase();
    const delivSel=getSelectedDeliv();   // null = no filter (all / none selected)
    const weekSel=getSelectedWeeks();   // null = no filter (all / none selected)
    filteredReqs=requirements.filter(r=>{
        if(q && !(r.title.toLowerCase().includes(q)||String(r.id).includes(q))) return false;
        if(delivSel && !reqMatchesDeliv(r,delivSel)) return false;
        if(weekSel && !weekSel.has(weekKeyOf(r))) return false;
        return true;
    });
    // Order by week (Week 1, Week 2, …); untagged requirements fall to the end.
    // Array.sort is stable, so same/no-week items keep their original order.
    filteredReqs.sort((a,b)=>{
        const wa=reqWeekNum(a), wb=reqWeekNum(b);
        if(wa==null&&wb==null) return 0;
        if(wa==null) return 1;
        if(wb==null) return -1;
        return wa-wb;
    });
    renderExcel();
}
function filterReqs(){ applyReqFilters(); }

/* Re-fetch the requirements + existing-task state for the current Sprint/Area/filter. */
function refreshRequirements(){
    if(!selectedIter){showToast('❌ Select a sprint first','err');return;}
    loadRequirements({silent:true});
}

/* ── DELIVERABLE-TYPE MULTISELECT (Tab 1) ── */
let _delivOpen=false;
function toggleDelivDrop(e){
    if(e) e.stopPropagation();
    _delivOpen=!_delivOpen;
    document.getElementById('delivMsDrop').classList.toggle('open',_delivOpen);
    document.getElementById('delivMsBtn').classList.toggle('open',_delivOpen);
}
document.addEventListener('click',function(e){
    const w=document.getElementById('delivMs');
    if(w&&!w.contains(e.target)){
        _delivOpen=false;
        const d=document.getElementById('delivMsDrop'); if(d) d.classList.remove('open');
        const b=document.getElementById('delivMsBtn'); if(b) b.classList.remove('open');
    }
});
function toggleAllDeliv(ch){
    document.querySelectorAll('.deliv-cb').forEach(cb=>cb.checked=ch);
    updateDelivLabel(); reloadForDeliv();
}
function onDelivChange(){
    const all=document.querySelectorAll('.deliv-cb');
    const checked=[...all].filter(cb=>cb.checked);
    const a=document.getElementById('delivAll'); if(a) a.checked=checked.length===all.length;
    updateDelivLabel(); reloadForDeliv();
}
function updateDelivLabel(){
    const all=document.querySelectorAll('.deliv-cb');
    const checked=[...all].filter(cb=>cb.checked);
    const btn=document.getElementById('delivMsBtn'); if(!btn) return;
    if(checked.length===all.length||checked.length===0){ btn.textContent='All Deliverable Types'; }
    else{ btn.textContent=checked.map(cb=>cb.value==='Deliverables Adhoc'?'Adhoc':cb.value).join(', '); }
}
/* Does a requirement match the selected deliverable-type filters?
   Regular values match a whole tag (case-insensitive). The special "Misc" value
   matches requirements tagged ALM OR Regression. */
function reqMatchesDeliv(r,delivSel){
    const tags=String((r&&r.tags)||'').split(';').map(t=>t.trim().toLowerCase());
    return delivSel.some(sel=>{
        if(sel==='Misc') return tags.includes('alm')||tags.includes('regression');
        return tags.includes(String(sel).toLowerCase());
    });
}
/* Returns array of exact tag strings to match, or null for "no filter" (all/none). */
function getSelectedDeliv(){
    const all=[...document.querySelectorAll('.deliv-cb')];
    if(!all.length) return null;
    const checked=all.filter(cb=>cb.checked).map(cb=>cb.value);
    if(checked.length===all.length||checked.length===0) return null;
    return checked;
}
/* Deliverable filter drives a fresh server fetch so data is always latest. */
function reloadForDeliv(){
    if(!selectedIter||!reqGridVisible()){
        // Not loaded yet — the filter will be applied on the next Load Requirements
        return;
    }
    loadRequirements({silent:true});
}


/* ══ WEEK FILTER ═══════════════════════════════════════════════════════════
   Weeks are not a field in Azure DevOps — they come from the requirement's own
   tags ("Week 1", "week2", "Wk-3"), the same source the inline week pill and
   the week sort already use (reqWeekNum). The options are therefore rebuilt
   from whatever the current Sprint / Area actually returned, and filtering is
   purely client-side: no refetch. */
let _wkOpen=false;
/* Filter key for a requirement: its week number, or 'none' when untagged. */
function weekKeyOf(r){ const n=reqWeekNum(r); return n==null?'none':String(n); }

/* Rebuild the dropdown from the loaded requirements, keeping any ticks the user
   already made for weeks that still exist. */
function buildWeekFilter(){
    const drop=document.getElementById('wkMsDrop');
    if(!drop) return;
    const prev={};
    drop.querySelectorAll('.wk-cb').forEach(cb=>{prev[cb.value]=cb.checked;});

    const nums=[...new Set(requirements.map(r=>reqWeekNum(r)).filter(n=>n!=null))].sort((a,b)=>a-b);
    const hasNone=requirements.some(r=>reqWeekNum(r)==null);

    if(!nums.length&&!hasNone){
        drop.innerHTML='<div class="wk-ms-empty">No week tags in this sprint</div>';
        updateWeekLabel();
        return;
    }
    const row=(val,label,extra)=>{
        const ck=(prev[val]===undefined)?true:prev[val];
        return `<label class="fp-multiselect-item"><input type="checkbox" class="wk-cb" value="${escAttr(val)}"${ck?' checked':''}
            onchange="onWeekChange()" style="accent-color:var(--acc);"> ${escHtml(label)}${extra||''}</label>`;
    };
    const allCk=Object.keys(prev).length?Object.values(prev).every(Boolean):true;
    drop.innerHTML=
        `<label class="fp-multiselect-item select-all"><input type="checkbox" id="wkAll"${allCk?' checked':''}
            onchange="toggleAllWeeks(this.checked)" style="accent-color:var(--acc);"> Select All</label>`+
        nums.map(n=>row(String(n),'Week '+n)).join('')+
        (hasNone?row('none','No week tag','<span style="color:var(--td);font-size:.6rem;margin-left:2px;">(untagged)</span>'):'');
    updateWeekLabel();
}
function toggleWeekDrop(e){
    if(e) e.stopPropagation();
    _wkOpen=!_wkOpen;
    document.getElementById('wkMsDrop').classList.toggle('open',_wkOpen);
    document.getElementById('wkMsBtn').classList.toggle('open',_wkOpen);
}
document.addEventListener('click',function(e){
    const w=document.getElementById('wkMs');
    if(w&&!w.contains(e.target)){
        _wkOpen=false;
        const d=document.getElementById('wkMsDrop'); if(d) d.classList.remove('open');
        const b=document.getElementById('wkMsBtn');  if(b) b.classList.remove('open');
    }
});
function toggleAllWeeks(ch){
    document.querySelectorAll('.wk-cb').forEach(cb=>cb.checked=ch);
    updateWeekLabel(); reqPage=1; applyReqFilters();
}
function onWeekChange(){
    const all=document.querySelectorAll('.wk-cb');
    const checked=[...all].filter(cb=>cb.checked);
    const a=document.getElementById('wkAll'); if(a) a.checked=checked.length===all.length;
    updateWeekLabel(); reqPage=1; applyReqFilters();
}
function updateWeekLabel(){
    const all=[...document.querySelectorAll('.wk-cb')];
    const checked=all.filter(cb=>cb.checked);
    const btn=document.getElementById('wkMsBtn'); if(!btn) return;
    if(!all.length||checked.length===all.length||checked.length===0){ btn.textContent='All Weeks'; return; }
    if(checked.length<=2){ btn.textContent=checked.map(cb=>cb.value==='none'?'No week':'Week '+cb.value).join(', '); }
    else { btn.textContent=checked.length+' weeks selected'; }
}
/* Set of selected week keys, or null when the filter is off (all / none ticked). */
function getSelectedWeeks(){
    const all=[...document.querySelectorAll('.wk-cb')];
    if(!all.length) return null;
    const checked=all.filter(cb=>cb.checked).map(cb=>cb.value);
    if(checked.length===all.length||checked.length===0) return null;
    return new Set(checked);
}

/* ══ SHELL BRIDGE ══════════════════════════════════════════════════════════
   The master bar (Project · Sprint · Area) and the Load button live in the
   root shell; this view only reacts. */
let _ctxKey='';
QAChild.onContext(function(c){
    const key=[c.project,c.iter,c.area].join('|');
    if(_ctxKey && key!==_ctxKey){
        // A different Project / Sprint / Area — drop everything derived from the old one.
        onAreaChange();
    }
    _ctxKey=key;
    renderCtxHint();
});
QAChild.onLoad(function(){ loadRequirements(); });

function renderCtxHint(){
    const el=document.getElementById('ctxHint'); if(!el) return;
    el.innerHTML=selectedIter
        ? `Sprint <b>${escHtml(pathLeaf(selectedIter))}</b> · Area <b>${escHtml(selectedArea?pathLeaf(selectedArea):'— none selected —')}</b>`
        : 'Select a Sprint and Area in the header, then press Load.';
}

window.addEventListener('DOMContentLoaded',function(){
    QAChild.loadButton('📋 Load Requirements',true);
    QAChild.ready();
    updateDelivLabel();
    updateWeekLabel();
});
