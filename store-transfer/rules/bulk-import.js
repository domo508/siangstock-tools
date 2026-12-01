(function(root){
  "use strict";
  const MAX_ITEMS=500, MAX_BYTES=5*1024*1024;
  const normalize=value=>String(value??"").normalize("NFKC").trim().toUpperCase();
  const header=value=>normalize(value).replace(/[\s\u200B-\u200D\uFEFF]/g,"");
  function readFile(buffer,name,XLSX){
    if(!/\.(xlsx|xls|csv)$/i.test(name))throw Error("請選擇.xlsx、.xls或UTF-8 CSV檔案。");
    if(!buffer.byteLength||buffer.byteLength>MAX_BYTES)throw Error("檔案須有內容且不超過5MB。");
    const options={cellStyles:true,cellFormula:true,cellDates:false,raw:true};
    let workbook;
    if(/\.csv$/i.test(name)){
      let text;try{text=new TextDecoder("utf-8",{fatal:true}).decode(buffer);}catch(_){throw Error("CSV編碼無法讀取，請另存為CSV UTF-8後重新匯入。");}
      workbook=XLSX.read(text,{...options,type:"string"});
    }else workbook=XLSX.read(buffer,{...options,type:"array"});
    return parseWorkbook(workbook,XLSX);
  }
  function parseWorkbook(workbook,XLSX){
    const sheets=(workbook.SheetNames||[]).filter(name=>workbook.Sheets[name]?.["!ref"]);
    if(sheets.length!==1)throw Error("請使用只有一個工作表的匯入檔，避免誤讀其他清單。");
    const sheet=workbook.Sheets[sheets[0]],range=XLSX.utils.decode_range(sheet["!ref"]);
    if(range.e.r>5000||range.e.c>29)throw Error("匯入範圍過大，請使用範本並移除多餘列欄。");
    const cell=(r,c)=>sheet[XLSX.utils.encode_cell({r,c})];
    let title=-1,column=-1;
    for(let r=range.s.r;r<=range.e.r;r++){
      const populated=[];for(let c=range.s.c;c<=range.e.c;c++){const x=cell(r,c);if(x?.f||String(x?.v??"").trim())populated.push({x,c});}
      if(!populated.length)continue;
      const matches=populated.filter(({x})=>["ERP品號","品號","貨號"].includes(header(x.v)));
      if(matches.length!==1||matches[0].x.f)throw Error("第一個有內容的列須有唯一的「ERP品號」欄位，不支援公式標題。");
      title=r;column=matches[0].c;break;
    }
    if(title<0)throw Error("找不到ERP品號欄位。");
    const entries=[];
    for(let r=title+1;r<=range.e.r;r++){
      let hasData=false;for(let c=range.s.c;c<=range.e.c;c++){const x=cell(r,c);if(x?.f||String(x?.v??"").trim())hasData=true;}
      if(!hasData)continue;
      const x=cell(r,column);let sku="",error="";
      if(x?.f)error="品號不可使用公式，請貼上純文字值。";
      else if(!x||!String(x.v??"").trim())error="缺少ERP品號。";
      else if(!["s","str","n"].includes(x.t)||x.t==="n"&&(!Number.isSafeInteger(x.v)||x.v<0||XLSX.SSF.is_date(x.z||"")))error="品號格式無法安全辨識，請改為文字。";
      else {sku=normalize(x.t==="n"?XLSX.utils.format_cell(x):x.v);if(!/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(sku)||x.t==="n"&&/[Ee][+-]\d/.test(sku))error="請填一個完整品號，不支援關鍵字、萬用字元或多個品號。";}
      entries.push({row:r+1,sku,error});
      if(entries.length>MAX_ITEMS)throw Error("每次最多匯入500筆，請分批準備清單。");
    }
    if(!entries.length)throw Error("檔案沒有可核對的品號，請填寫範本後匯入。");
    return entries;
  }
  function plan(entries,master,existing){
    const seen=new Set(),known=new Map(existing.map(x=>[normalize(x.sku),x])),rows=[];
    for(const item of entries){
      const row={...item,name:"",kind:"invalid",message:item.error||""};
      if(!row.error){
        if(seen.has(row.sku)){row.kind="duplicate";row.message="檔內重複，略過。";}
        else{seen.add(row.sku);const current=known.get(row.sku),product=master.get(row.sku);
          if(current){row.name=current.productName||product?.name||"";row.kind="existing";row.message=current.enabled===false?"已存在但目前暫停；略過，不自動啟用。":"已在硬性排除清單，略過。";}
          else if(!product)row.message="最新商品主檔找不到此品號，請確認完整品號。";
          else if(!String(product.name||"").trim()||String(product.name).length>300)row.message="主檔品名缺漏或過長，請先確認主檔。";
          else {row.name=product.name;row.kind="add";row.message="新增：全部門市、長期完全排除。";}
        }
      }
      rows.push(row);
    }
    const additions=rows.filter(r=>r.kind==="add").map(r=>({sku:r.sku,productName:r.name,enabled:true})),errors=rows.filter(r=>r.kind==="invalid").length;
    const capacity=existing.length+additions.length>MAX_ITEMS;
    return {rows,additions,errors,skipped:rows.length-additions.length-errors,capacity,canAdd:!!additions.length&&!errors&&!capacity};
  }
  root.TransferBulkImport={readFile,parseWorkbook,plan,MAX_ITEMS,MAX_BYTES};
})(globalThis);
