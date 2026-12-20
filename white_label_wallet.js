"use strict";
const digits=value=>String(value||"").replace(/\D/g,"");
const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase();
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// A carteira, o titular e a situação precisam vir da mesma conta de produção.
function checkOwnership(carrier,account,wallets,status,postalWallets){
 const id=carrier.asaas_wallet_id;
 if(!uuid.test(id)||digits(carrier.cnpj).length!==14)return "FORMAT";
 if(!Array.isArray(postalWallets?.data)||postalWallets.hasMore||!postalWallets.data.length||
    postalWallets.data.some(w=>!uuid.test(w?.id)))return "UNAVAILABLE";
 if(postalWallets.data.some(w=>same(w.id,id)))return "SELF";
 if(digits(account?.cpfCnpj)!==digits(carrier.cnpj)||!Array.isArray(wallets?.data)||
    !wallets.data.some(w=>same(w?.id,id)))return "MISMATCH";
 if(status?.general!=="APPROVED"||status.commercialInfo!=="APPROVED"||
    status.documentation!=="APPROVED"||status.bankAccountInfo!=="APPROVED")return "INACTIVE";
 return "VERIFIED";
}

function matchedProof(c){
 const proof=c.external_wallet_proof;
 return Boolean(proof?.verifiedAt && proof.actor && proof.cnpj===c.cnpj &&
   same(proof.wallet,c.asaas_wallet_id) && proof.source==="ASAAS_PRODUCTION");
}

// Credencial transitória da transportadora, sem reutilizar o cliente da Postal.
// Somente consultas de leitura a endereços fixos e sem seguir redirecionamentos.
async function verifyExternal(pool,asaas,wl,key,request=fetch){
 const c=wl.carrier,u=wl.account;
 if(u.role!=="WL_MASTER"||u.must_change_password||u.carrier_id!==c.id||
    !c.operational_enabled||c.status!=="DRAFT"||c.posting_pix)return "BLOCKED";
 if(!uuid.test(c.asaas_wallet_id)||digits(c.cnpj).length!==14)return "FORMAT";
 if(typeof key!=="string"||!/^\$aact_prod_[!-~]{10,1000}$/.test(key))return "KEY";
 const read=async path=>{
   const response=await request("https://api.asaas.com/v3/"+path,{
     method:"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(12000),
     headers:{accept:"application/json","user-agent":"PostalBalcao/1.3",access_token:key}
   });
   if(!response.ok)throw new Error([401,403].includes(response.status)?"KEY":"UNAVAILABLE");
   return response.json();
 };
 let result;
 try{
   const [account,wallets,status,postal]=await Promise.all([
     read("myAccount/commercialInfo/"),read("wallets/"),read("myAccount/status/"),
     asaas.asaasFetch("/wallets/",{method:"GET",redirect:"error"}).catch(()=>null)
   ]);
   result=checkOwnership(c,account,wallets,status,postal);
 }catch(error){return error.message==="KEY"?"KEY":"UNAVAILABLE";}
 if(result!=="VERIFIED")return result;
 const saved=await pool.query(`UPDATE white_label_carriers c SET external_wallet_proof=jsonb_build_object(
   'source','ASAAS_PRODUCTION','wallet',c.asaas_wallet_id,'cnpj',c.cnpj,
   'actor',$4::text,'verifiedAt',now())
   WHERE c.id=$1 AND c.operational_enabled AND NOT c.posting_pix AND c.status='DRAFT'
   AND c.cnpj=$2 AND c.asaas_wallet_id=$3
   AND EXISTS (SELECT 1 FROM wl_accounts a WHERE a.id=$4::text::uuid AND a.carrier_id=c.id
     AND a.active AND a.role='WL_MASTER' AND NOT a.must_change_password AND a.session_version=$5)
   AND NOT EXISTS (SELECT 1 FROM white_label_carriers other WHERE other.id<>c.id
     AND lower(other.asaas_wallet_id)=lower(c.asaas_wallet_id)) RETURNING id`,
   [c.id,c.cnpj,c.asaas_wallet_id,u.id,u.session_version]);
 return saved.rows.length?"VERIFIED":"CHANGED";
}
module.exports={checkOwnership,matchedProof,verifyExternal};
