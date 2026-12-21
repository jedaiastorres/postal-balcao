const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const unzipper=require("unzipper");
test("downloaded WooCommerce ZIP contains exactly the reviewed plugin sources",async()=>{
  const root=path.join(__dirname,"..");
  const zip=await unzipper.Open.buffer(await fs.readFile(path.join(root,"public/downloads/postal-servicos-woocommerce.zip")));
  assert.deepEqual(zip.files.map(file=>file.path).sort(),["postal-servicos/postal-servicos.php","postal-servicos/readme.txt"]);
  for(const file of zip.files)assert.deepEqual(await file.buffer(),await fs.readFile(path.join(root,"integrations/woocommerce",file.path)));
});
