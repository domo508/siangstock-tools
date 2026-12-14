'use strict';
importScripts('../inventory/assets/xlsx.full.min.js','occupied-inventory.js?v=20261214-transfer-occupied-documents-r1','occupied-reader.js?v=20261214-transfer-occupied-documents-r1');
self.addEventListener('message',async event=>{
  try{const report=await OccupiedInventoryReader.readFile(event.data.file,XLSX,rows=>self.postMessage({progress:rows}));self.postMessage({ok:true,report});}
  catch(error){self.postMessage({ok:false,message:error.message||'佔用明細讀取失敗。'});}
});
