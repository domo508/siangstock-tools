import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {describe,it,expect} from 'vitest';
const app=readFileSync('../procurement-planning/app.js','utf8'),c={};vm.createContext(c);vm.runInContext(app.slice(app.indexOf('  function localParentPublicationMessage('),app.indexOf('  function renderResumeDrafts(')),c);
describe('本機母批次共用失敗原因可回看',()=>{
 it('顯示真實保存原因及母批次ID，不改草稿內容或數量',()=>{const d={id:'PLAN-20261214031508-synthetic',analysis:{rows:[{sku:'S',quantity:42}]},autoShare:{status:'failed',message:'母批次缺少完整商品目錄或主檔版本，未發布。'}},before=JSON.stringify(d);expect(c.localParentPublicationMessage(d)).toContain(d.id);expect(c.localParentPublicationMessage(d)).toContain(d.autoShare.message);expect(JSON.stringify(d)).toBe(before);});
 it('等待中或舊紀錄無原因時明示未確認，不猜測失敗原因',()=>{expect(c.localParentPublicationMessage({id:'P',autoShare:{status:'pending'}})).toContain('上次發布尚未完成');expect(c.localParentPublicationMessage({id:'P',autoShare:{status:'failed'}})).toContain('請保留本機結果');});
 it('已共用及舊非自動共用紀錄不顯示錯誤',()=>{expect(c.localParentPublicationMessage({id:'P',autoShare:{status:'shared'}})).toBe('');expect(c.localParentPublicationMessage({id:'OLD'})).toBe('');});
 it('原因透過textContent呈現，不執行來源字串',()=>{const d={id:'P',autoShare:{status:'failed',message:'<img src=x onerror=alert(1)>'}};expect(c.localParentPublicationMessage(d)).toContain(d.autoShare.message);expect(app).toContain('note.textContent=publicationMessage');});
});
