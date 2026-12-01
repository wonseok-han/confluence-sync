import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../src/web/client/app.js',import.meta.url),'utf8');
const preferences=source.slice(source.indexOf('const explorerState ='),source.indexOf('function loadPreferences()'));
const handler=source.slice(source.indexOf('async function pickFolder(kind)'),source.indexOf("$('choose-base').onclick"));
function fixture({cancel=false}={}) {
 const nodes=new Map(['base-input','out-input','sync-references','direction','fix','sync-verify','sync-pull-format','side-by-side'].map(id=>[id,{value:'/workspace/old/selected',dataset:{path:'/workspace/old/selected'}}]));
 const calls=[],saved=[];
 const ctx={busy:false,base:'/workspace/old',folder:'/workspace/old/sub',file:'/workspace/old/sub/a.md',parent:'/workspace/old',selectedDirectory:true,
  mode:'sync',restoring:false,convertKind:'file',navigation:0,entries:[{name:'old.md'}],treeCache:new Map(),expanded:new Set(['/workspace/old']),treeLoading:new Set(),workspaces:{convert:{base:'/workspace/old'},sync:{base:'/workspace/old'}},
  $:id=>nodes.get(id),controls(){},render(){},status:()=>{},clearSearch(){},reset(){calls.push('reset');},
  api:async()=>cancel?{}:{path:'/workspace/new'},browse:async(...args)=>{calls.push(['browse',...args]);},
  localStorage:{setItem(key,value){assert.equal(key,'csync.workspace.v1');saved.push(JSON.parse(value));calls.push('save');}},
  location:{reload(){calls.push('reload');}},
 };
 runInNewContext(preferences+handler+'\nglobalThis.pick=pickFolder;',ctx);
 return {ctx,nodes,calls,saved};
}

test('local base changes browse the selected directory and output paths stay editable',async()=>{
 const base=fixture();await base.ctx.pick('base');assert.deepEqual(base.calls,[['browse','/workspace/new',true]]);
 const output=fixture();await output.ctx.pick('out');output.ctx.savePreferences();
 assert.equal(output.nodes.get('out-input').value,'/workspace/new');assert.equal(output.saved[0].out,'/workspace/new');
});

test('cancelled selection keeps both explorers and mount preferences intact',async()=>{
 const cancelled=fixture({cancel:true});await cancelled.ctx.pick('base');
 assert.equal(cancelled.ctx.base,'/workspace/old');assert.equal(cancelled.nodes.get('out-input').value,'/workspace/old/selected');assert.deepEqual(cancelled.calls,[]);
});


test('switching workflow restores its own explorer',async()=>{
 const s=fixture(),show=source.slice(source.indexOf('async function showMode(next)'),source.indexOf("for (const name of ['convert', 'sync']) {",source.indexOf('async function showMode(next)')));
 s.ctx.workspaces.convert={base:'/workspace/convert-root'};
 s.ctx.loadPreferences=()=>s.saved.at(-1);s.ctx.displayMode=next=>{s.ctx.mode=next;};s.ctx.restoreExplorer=async saved=>{s.calls.push(['restore',saved.base]);};
 runInNewContext(show+'\nglobalThis.switchMode=showMode;',s.ctx);await s.ctx.switchMode('convert');
 assert.equal(s.saved[0].workspaces.sync.base,'/workspace/old');
 assert.ok(s.calls.some(call=>Array.isArray(call)&&call[0]==='restore'&&call[1]==='/workspace/convert-root'));assert.ok(!s.calls.includes('reload'));
});
