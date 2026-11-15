const assert = require('node:assert/strict');
const fs=require('node:fs');
const {createImportedRulesReviewHandler}=require('../server-src/staff/imported-rules-review.cjs');
const page=require('../server-src/staff/imported-rules-page.cjs');
function response(){return {headers:{},code:0,body:null,setHeader(k,v){this.headers[k]=v;},status(s){this.code=s;return this;},json(b){this.body=b;return this;},send(b){this.body=b;return this;}}}
(async()=>{let n=0;
for(const [name,method,session,admin,expected] of [['anonymous','GET',null,false,401],['ordinary user','GET',{email:'test@example.test'},false,403],['staff','GET',{},true,200],['post','POST',{},true,405]]){
const res=response();const core={noStore:r=>r.setHeader('Cache-Control','no-store'),identityFromRequest:async()=>session,isAdmin:()=>admin};await createImportedRulesReviewHandler({core})({method},res);assert.equal(res.code,expected);assert.equal(res.headers['Cache-Control'],'no-store');if(expected!==200)assert(!JSON.stringify(res.body).includes('warfarin'));else{assert(res.headers['Content-Security-Policy'].includes("connect-src 'none'"));assert(res.headers['Content-Security-Policy'].includes("script-src 'sha256-"));assert(page.includes('Professional review only'));}console.log('PASS '+name);n++;}
const res=response();await createImportedRulesReviewHandler({core:{noStore(){},identityFromRequest:async()=>{throw Error('secret')},isAdmin:()=>true}})({method:'GET'},res);assert.equal(res.code,503);assert(!JSON.stringify(res.body).includes('secret'));n++;
assert(fs.readFileSync('vercel.json','utf8').includes('"source": "/server-src/:path*"'));n++;
console.log(n+' endpoint and isolation checks passed (not clinical validation).');})();
