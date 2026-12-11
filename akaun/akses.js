'use strict'
const params = new URLSearchParams(location.search)
const marketing = params.get('produk') === 'marketing'
const loginTarget = marketing ? 'bil-marketing' : 'bil-copilot'
const byId = id => document.getElementById(id)
const name = marketing ? 'BeShare AI Marketing' : 'Business Copilot'
byId('title').textContent = 'Akses '+name
try { byId('account').textContent = JSON.parse(localStorage.getItem('beshare-akaun'))?.email || '' } catch {}
byId('check').href = marketing ? '../marketing/' : '../penasihat/'
const productionSite = ['https://beshareaisolution.com', 'https://www.beshareaisolution.com'].includes(location.origin)
const earlyOffer = byId('early-access')
if (earlyOffer && productionSite && !marketing && !params.has('bil') && params.get('status') !== 'suspended') earlyOffer.hidden = false
const legacyCheckout = marketing ? 'https://buy.stripe.com/4gMdR167H7rD9Tg9sb8EM01' : 'https://buy.stripe.com/3cIaEP9jT7rD5D0gUD8EM00'
byId('pay').textContent = 'Langgan '+(marketing ? 'RM69' : 'RM49')+' sebulan'
if(params.get('status')==='suspended'){
  byId('pay').hidden=true
  byId('note').textContent='Akses produk ini digantung. Hubungi BeShare untuk menyemak akaun anda.'
}
byId('switch').onclick=()=>{ localStorage.removeItem('beshare-akaun'); location.assign('./?selepas='+loginTarget) }

if (params.get('status') !== 'suspended') {
  const accountOrigin = typeof BeshareAsal !== 'undefined'
    ? BeshareAsal.asalPerkhidmatan(location.origin)?.akaun : null
  const api = accountOrigin ? accountOrigin+'/api/akaun' : null
  const product = marketing ? 'marketing' : 'copilot'
  const billing = '/bil' + (marketing ? '/marketing' : '')
  let stored
  try { stored = JSON.parse(localStorage.getItem('beshare-akaun')) } catch {}
  const pay = byId('pay')
  const note = byId('note')
  pay.removeAttribute('href')
  pay.setAttribute('aria-disabled','true')
  if (typeof stored?.token !== 'string' || !stored.token) {
    pay.href = './?selepas='+loginTarget
    pay.textContent = 'Log masuk untuk melanggan'
    pay.removeAttribute('aria-disabled')
  } else if (!api) {
    note.textContent = 'Hos ini tidak menyokong pembayaran BeShare.'
  } else {
    const auth = { Authorization: 'Bearer '+stored.token }
    const mode = params.get('bil')
    const checkAccess = async () => {
      try {
        const status = await fetch(api+'/izin/'+product, { headers: auth, cache: 'no-store' })
        if (status.ok) {
          if (mode === 'berjaya') location.replace(byId('check').href)
          else { pay.href = byId('check').href; pay.textContent = 'Buka ruang kerja'; pay.removeAttribute('aria-disabled') }
          return true
        }
        if (status.status !== 402) throw new Error()
        return false
      } catch { return null }
    }
    fetch(api+'/bil/akses/'+product, { headers: auth, cache: 'no-store' }).then(async res => {
      if (!res.ok) throw new Error()
      const access = await checkAccess()
      if (access === true) return
      if (access === null) throw new Error()
      const data = await res.json()
      if (data.auto_access === false && productionSite) {
        pay.href = legacyCheckout
        pay.removeAttribute('aria-disabled')
        return
      }
      if (data.auto_access !== true || data.mode !== (productionSite ? 'live' : 'test')) throw new Error()
      if (!Number.isSafeInteger(data.amount) || data.currency !== 'myr') return
      pay.removeAttribute('href')
      pay.removeAttribute('aria-disabled')
      pay.setAttribute('role','button')
      pay.tabIndex = 0
      pay.textContent = 'Langgan RM'+(data.amount/100).toFixed(2)+' sebulan'
      note.textContent = data.mode === 'test' ? 'Mod ujian Stripe. Tiada caj sebenar.' :
        'Akses dibuka selepas Stripe mengesahkan bayaran.'
      if (mode === 'berjaya') {
        note.textContent = 'Stripe sedang mengesahkan bayaran. Jika akses belum dibuka, tekan Semak semula akses.'
        pay.hidden = true
        for (const delay of [1500, 3000, 5000, 8000]) {
          await new Promise(resolve => setTimeout(resolve, delay))
          let current
          try { current = JSON.parse(localStorage.getItem('beshare-akaun')) } catch {}
          if (current?.token !== stored.token || await checkAccess() === true) break
        }
        return
      }
      let busy = false
      const start = async event => {
        event.preventDefault()
        if (busy) return
        busy = true
        pay.setAttribute('aria-disabled','true')
        try {
          const res = await fetch(api+billing+'/checkout', { method: 'POST',
            headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' })
          const result = await res.json()
          if (!res.ok || result.ok !== true) throw new Error(result.error || 'Checkout belum tersedia.')
          const url = new URL(result.url)
          const expectedSession = data.mode === 'test' ? 'cs_test_' : 'cs_live_'
          if (url.origin !== 'https://checkout.stripe.com' || url.username || url.password ||
              !['/c/pay/','/g/pay/'].some(prefix => url.pathname.startsWith(prefix+expectedSession)))
            throw new Error('Pautan pembayaran tidak sah.')
          location.assign(url.href)
        } catch (error) {
          note.textContent = error.message
          busy = false
          pay.removeAttribute('aria-disabled')
        }
      }
      pay.addEventListener('click', start)
      pay.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') void start(event)
      })
    }).catch(() => { note.textContent = 'Status pembayaran belum dapat disemak. Muat semula halaman atau hubungi BeShare.' })
  }
}
