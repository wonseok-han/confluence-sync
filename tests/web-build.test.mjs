import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
test('local web loads Monaco on demand and leaves PDF rendering to Node',async()=>{
 const result=await build({entryPoints:{app:'src/web/client/app.js','editor.worker':'node_modules/monaco-editor/esm/vs/editor/editor.worker.js'},outdir:'dist/web/assets',bundle:true,format:'esm',splitting:true,minify:true,write:false,metafile:true,loader:{'.ttf':'file'},chunkNames:'chunks/[name]-[hash]'});
 const outputs=result.metafile.outputs,initial=new Set();
 function collect(path){if(initial.has(path))return;initial.add(path);for(const item of outputs[path].imports)if(item.kind==='import-statement')collect(item.path);}
 collect('dist/web/assets/app.js');
 const eagerInputs=[...initial].flatMap(path=>Object.keys(outputs[path].inputs));
 assert.equal(eagerInputs.some(path=>/node_modules\/(?:monaco-editor|pdfjs-dist)\//.test(path)),false);
 assert.ok([...initial].reduce((total,path)=>total+outputs[path].bytes,0)<150_000);
 assert.ok(Object.values(outputs).some(out=>out.entryPoint==='src/web/client/monaco.js'));
 assert.ok(Object.values(outputs).every(out=>Object.keys(out.inputs).every(path=>!path.includes('/pdfjs-dist/'))));
});
