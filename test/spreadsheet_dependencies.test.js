"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const os=require("node:os");
const {createRequire}=require("node:module");
const ExcelJS=require("exceljs");

test("archive utilities preserve absolute exclusions under a directory with literal braces",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"postal-{imports}-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,"private"));
  await fs.writeFile(path.join(root,"public.txt"),"public");
  await fs.writeFile(path.join(root,"private","internal.txt"),"internal");
  const excelRequire=createRequire(require.resolve("exceljs"));
  const archiveRequire=createRequire(excelRequire.resolve("archiver"));
  const zipRequire=createRequire(archiveRequire.resolve("zip-stream"));
  // Both copies of archiver-utils must retain their synchronous expand API.
  for(const parent of [archiveRequire,zipRequire]){
    const utils=parent("archiver-utils");
    const found=utils.file.expand({cwd:root,nodir:true,ignore:[path.join(root,"private/**")]},"**/*.txt");
    assert.deepEqual(found,["public.txt"]);
    assert.deepEqual(utils.file.expand({cwd:root,filter:"isFile"},["*.txt"]),["public.txt"]);
  }
});

test("ExcelJS streaming ZIP writer preserves workbook values and formatting",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"postal-excel-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const filename=path.join(root,"postagens.xlsx");
  const book=new ExcelJS.stream.xlsx.WorkbookWriter({filename,useStyles:true,useSharedStrings:true});
  const sheet=book.addWorksheet("Envios");
  sheet.addRow(["Referência","CEP","Valor"]).commit();
  const row=sheet.addRow(["PEDIDO-1","01001000",123.45]);
  row.getCell(2).numFmt="@";
  row.getCell(3).numFmt="0.00";
  row.commit();
  await book.commit();
  const restored=new ExcelJS.Workbook();
  await restored.xlsx.readFile(filename);
  const result=restored.getWorksheet("Envios");
  assert.equal(result.getCell("A2").value,"PEDIDO-1");
  assert.equal(result.getCell("B2").value,"01001000");
  assert.equal(result.getCell("C2").value,123.45);
  assert.equal(result.getCell("C2").numFmt,"0.00");
});
