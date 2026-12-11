const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const root = require('node:path').join(__dirname, '..')
const sources = ['akaun-asal.js','akaun/akses.js'].map(p => fs.readFileSync(root+'/'+p, 'utf8'))
const stage = 'https://staging.beshareaisolution.com'
const production = 'https://beshareaisolution.com'
function element() {
  return {links:{}, href:'#', hidden:true, setAttribute(){}, removeAttribute(k){ delete this[k] },
    addEventListener(k, fn){ this.links[k] = fn }}
}
async function visit({site=stage, billing={auto_access:false}, offline=false, checkout, query='?produk=marketing', signedIn=true}={}) {
  const fields = Object.fromEntries(['title','account','check','pay','note','switch','early-access'].map(k=>[k,element()]))
  const calls=[], redirects=[]
  const context = { URL, URLSearchParams, setTimeout, document:{getElementById:k=>fields[k]},
    localStorage:{getItem:()=>signedIn ? JSON.stringify({token:'test-token'}) : null},
    location:{origin:site, search:query, assign:u=>redirects.push(u), replace:u=>redirects.push(u)},
    fetch:async(u,opts)=>{ calls.push(u); if(offline) throw new Error();
      if(u.includes('/izin/')) return {ok:false,status:402};
      return {ok:true,json:async()=>opts.method==='POST'?{ok:true,url:checkout}:billing}; }}
  vm.createContext(context)
  for (const js of sources) vm.runInContext(js,context)
  await new Promise(resolve=>setImmediate(resolve))
  return {pay:fields.pay,early:fields['early-access'],calls,redirects}
}
const state=mode=>({mode,auto_access:true,amount:6900,currency:'myr'})
test('staging never falls back to a live payment link when off or unavailable', async()=>{
  for(const args of [{},{offline:true},{billing:state('live')}]) {
    const x=await visit(args)
    assert.equal(x.pay.href,undefined)
    assert.equal(x.pay.links.click,undefined)
  }
})
test('staging rejects a live Checkout URL even when the server reported Test mode', async()=>{
  const x=await visit({billing:state('test'), checkout:'https://checkout.stripe.com/g/pay/cs_live_fixture'})
  await x.pay.links.click({preventDefault(){}})
  assert.equal(x.redirects.length,0)
})
test('staging reaches only the mapped account API and opens its sandbox checkout', async()=>{
  for (const path of ['/c/pay/','/g/pay/']) {
    const checkout='https://checkout.stripe.com'+path+'cs_test_fixture'
    const x=await visit({billing:state('test'),checkout})
    await x.pay.links.click({preventDefault(){}})
    assert.deepEqual(x.redirects,[checkout])
    assert.equal(x.calls.at(-1),'https://akaun-staging.beshareaisolution.com/api/akaun/bil/marketing/checkout')
  }
})
test('production keeps the existing manual flow and rejects test billing configuration', async()=>{
  assert.match((await visit({site:production})).pay.href,/^https:\/\/buy\.stripe\.com\//)
  const x=await visit({site:production,billing:state('test')})
  assert.equal(x.pay.links.click,undefined)
  assert.equal(x.pay.href,undefined)
})

test('Early Access qualification stays separate from standard Copilot checkout', async()=>{
  assert.equal((await visit({site:production,query:'?produk=copilot'})).early.hidden,false)
  for(const [site,query] of [[stage,'?produk=copilot'],[production,'?produk=marketing'],
    [production,'?produk=copilot&status=suspended'],[production,'?produk=copilot&bil=berjaya']]){
    assert.equal((await visit({site,query})).early.hidden,true)
  }
})

test('purchase sign-in returns to the named checkout, never a supplied redirect', async()=>{
  const {target}=require('../akaun/kembali.js')
  for (const product of ['copilot','marketing']) {
    const x=await visit({site:production,query:'?produk='+product,signedIn:false})
    const login=new URL(x.pay.href,production+'/akaun/akses.html')
    assert.equal(login.pathname,'/akaun/')
    assert.equal(target(login.search),'./akses.html?produk='+product)
    assert.equal(x.calls.length,0)
  }
  assert.equal(target('?selepas=marketing'),'../marketing/')
  assert.equal(target('?selepas=https://example.invalid'),'../penasihat/#utama')
})
test('production opens only its live account-bound Checkout for the chosen product', async()=>{
  for (const product of ['copilot','marketing']) {
    const checkout='https://checkout.stripe.com/g/pay/cs_live_fixture'
    const x=await visit({site:production,query:'?produk='+product,billing:state('live'),checkout})
    await x.pay.links.click({preventDefault(){}})
    assert.deepEqual(x.redirects,[checkout])
    assert.equal(x.calls.at(-1),'https://akaun.beshareaisolution.com/api/akaun/bil'+(product==='marketing'?'/marketing':'')+'/checkout')
  }
})
