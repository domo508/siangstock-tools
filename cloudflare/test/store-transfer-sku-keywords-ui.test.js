import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {it,expect} from 'vitest';
const source=readFileSync('../store-transfer/rules/app.js','utf8');
function previewHarness(){
 const controls=Object.fromEntries(['match-type','keyword-mode','rule-keywords','preview-keywords','preview-rows','preview-table-wrap','match-preview','rule-name'].map(id=>[id,{value:'',innerHTML:'',hidden:false,disabled:false,className:''}]));
 controls['match-type'].value='sku_keyword';controls['keyword-mode'].value='any';controls['rule-keywords'].value='A10';
 let resolve;const pending=new Promise(r=>{resolve=r;});const context={state:{keywordPreviewKey:''},$:id=>controls[id],keywords:()=>controls['rule-keywords'].value.split(','),keywordPreviewKey:()=>JSON.stringify([controls['match-type'].value,controls['rule-keywords'].value,controls['keyword-mode'].value]),normalizedSku:v=>v.normalize('NFKC').trim().toUpperCase(),loadLatestProductMaster:()=>pending,previewProducts:()=>[{sku:'A102061',name:'合成床包'}],escapeHtml:v=>v,setFormStatus:message=>{context.message=message;}};
 vm.createContext(context);const begin=source.indexOf('  async function previewKeywords()'),end=source.indexOf('\n  function scheduleValues()',begin);vm.runInContext(source.slice(begin,end),context);return{controls,context,resolve};
}
it('查找期間改了英數條件時不把舊清單標記為已預覽，保留輸入且不寫入',async()=>{
 const h=previewHarness(),run=h.context.previewKeywords();h.controls['rule-keywords'].value='123';h.resolve(new Map());await run;expect(h.context.state.keywordPreviewKey).toBe('');expect(h.context.message).toMatch(/條件已變更/);expect(h.controls['rule-keywords'].value).toBe('123');expect(h.controls['preview-keywords'].disabled).toBe(false);
});
it('正常預覽完成後才建立相符條件憑據；不支援萬用字元',async()=>{
 const h=previewHarness(),run=h.context.previewKeywords();expect(h.context.state.keywordPreviewKey).toBe('');h.resolve(new Map());await run;expect(h.context.state.keywordPreviewKey).toContain('A10');expect(h.controls['preview-rows'].innerHTML).toContain('A102061');
 h.controls['rule-keywords'].value='A*';await h.context.previewKeywords();expect(h.context.state.keywordPreviewKey).toBe('');expect(h.context.message).toMatch(/萬用字元/);
});
