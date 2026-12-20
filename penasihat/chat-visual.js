(() => {
  'use strict'
  const e = key => document.getElementById('cv-'+key)
  const api='/api/akaun/copilot/studio-visual'
  const input=document.getElementById('tulis'), send=document.getElementById('hantar')
  const kinds=new Set(['image/png','image/jpeg','image/webp'])
  let owner=null, identity=null, epoch=0, sequence=0, fileSequence=0, pending=false, allowed=false, checking=false, checked=false, loading=false, attachment=null, choice=null, cards=[]
  const createPrompt=/^(?:(?:tolong|boleh(?: tak)?)\s+)?(?:buat(?:kan)?|cipta(?:kan)?|jana(?:kan)?|hasilkan)\s+(?:satu\s+)?(?:gambar|imej|visual|poster)\b/i
  const referPrompt=/(?:\b(?:edit|ubah|sunting|betulkan)\b.{0,35}\b(?:gambar|imej|visual|poster|latar|background)\b|\b(?:gambar|imej|visual|poster)\s+(?:tadi|tu|ini)\b|^(?:tukar|ubah|cerahkan|gelapkan)\s+(?:latar|background|sudut)|^(?:rapatkan|halakan)\s+(?:dua-dua\s+)?produk)/i
  const copyPrompt=/^(?:tolong\s+)?(?:tukar|ubah|betulkan|ganti|edit|masukkan|kekalkan)\s+(?:nama hadiah|wording|harga|tajuk|ejaan|ayat|logo|teks)\b/i
  const addCopy=/^(?:tolong\s+)?(?:tambah(?:kan)?|masukkan|letak(?:kan)?)\s+(?:wording|tajuk|ayat|teks)\b/i
  const wording=e('wording'), title=e('wording-title'), placement=e('wording-placement'), design=e('wording-design'), preview=e('wording-preview'), apply=e('wording-apply'), feedback=e('wording-feedback')
  const titleMax=100
  let wordingJob=null
  function readWording(raw){
    const remainder=raw.trim().replace(addCopy,'').trim()
    const position=/\b(?:di|kat|dekat)\s+bawah\b/i.test(remainder)?'bottom':'top'
    const quoted=remainder.match(/"([^"\n]+)"|“([^”\n]+)”/)
    const literal=quoted?.[1]??quoted?.[2]??remainder
      .replace(/^(?:(?:di|kat|dekat)\s+(?:bahagian\s+)?(?:atas|bawah)\s*[.:,]?\s*|:\s*)/i,'')
      .replace(/\s+(?:gunakan|guna|pakai)\s+font\b.*$/is,'')
      .trim()
    return {position,literal}
  }
  function renderWording(){
    const job=wordingJob, words=title.value.trim()
    apply.disabled=true;preview.hidden=true;feedback.textContent=''
    if(!job?.photo||job.saving)return
    if(!words){feedback.textContent='Masukkan teks yang hendak dipaparkan pada gambar.';return}
    const {photo}=job, w=photo.naturalWidth, h=photo.naturalHeight
    preview.width=w;preview.height=h
    const ctx=preview.getContext('2d')
    if(!ctx){feedback.textContent='Pratonton tidak dapat disediakan.';return}
    const edge=Math.min(w,h)
    const margin=Math.round(edge*.042), padding=Math.round(edge*.029)
    let size=Math.floor(edge*.074)
    const serif=design.value==='premium'
    const font=()=>`700 ${size}px ${serif?'Georgia, serif':'system-ui, sans-serif'}`
    ctx.font=font()
    while(ctx.measureText(words).width>w-2*(margin+padding)&&size>edge*.024){
      size--;ctx.font=font()
    }
    if(size<8||ctx.measureText(words).width>w-2*(margin+padding)){
      feedback.textContent='Teks terlalu panjang untuk gambar ini. Cuba tajuk lebih pendek.'
      return
    }
    const width=Math.ceil(ctx.measureText(words).width)+2*padding
    const height=Math.ceil(size*1.18)+2*padding
    const x=Math.round((w-width)/2), y=placement.value==='bottom'?h-margin-height:margin
    ctx.drawImage(photo,0,0)
    ctx.fillStyle=serif?'#261820':'#101925'
    ctx.beginPath()
    ctx.roundRect(x,y,width,height,Math.min(padding/2,10))
    ctx.fill()
    ctx.fillStyle=serif?'#fff0d4':'#fff';ctx.textAlign='center';ctx.textBaseline='middle'
    ctx.fillText(words,w/2,y+height/2)
    preview.hidden=false;apply.disabled=false
  }
  async function openWording(blob, target, values={}, viaChat=false){
    if(!blob||pending||wording.open||!ensure())return
    const job={id:epoch, target, photo:null, viaChat, chatInput:input.value, anchor:keadaan.mesej.at(-1)}
    wordingJob=job
    title.value=(values.literal??'').length<=titleMax?(values.literal??''):''
    placement.value=values.position??'top';design.value='premium'
    preview.hidden=true;apply.disabled=true
    feedback.textContent='Sedang menyediakan pratonton…'
    wording.showModal();title.focus()
    try{
      const photo=await fileImage(blob)
      if(wordingJob!==job||!wording.open)return
      if(photo.naturalWidth*photo.naturalHeight>30_000_000)throw Error()
      job.photo=photo
      renderWording()
    }catch{if(wordingJob===job)feedback.textContent='Gambar tidak dapat dibuka. Gambar asal kekal.'}
  }
  function forgetWording(){
    wordingJob=null;if(!wording)return;preview.width=1;preview.height=1
    if(wording.open)wording.close()
  }
  function keepCard(card, keep){
    cards.push(card)
    if(cards.length>6){
      const i=cards.findIndex(x=>x!==keep&&x!==card)
      URL.revokeObjectURL(cards.splice(i,1)[0].url)
    }
  }
  title?.addEventListener('input',renderWording)
  placement?.addEventListener('change',renderWording)
  design?.addEventListener('change',renderWording)
  e('wording-cancel')?.addEventListener('click',forgetWording)
  wording?.addEventListener('cancel',ev=>{ev.preventDefault();forgetWording()})
  apply?.addEventListener('click',()=>{
    const job=wordingJob
    if(!job||apply.disabled||!ensure()||job!==wordingJob)return
    const words=title.value.trim(), width=preview.width, height=preview.height
    apply.disabled=true;job.saving=true
    preview.toBlob(blob=>{
      if(job!==wordingJob||job.id!==epoch||!wording.open||!ensure())return
      if(!blob){job.saving=false;renderWording();feedback.textContent='Gambar tidak dapat disimpan. Cuba lagi.';return}
      keepCard({version:++sequence,brief:words,anchor:job.anchor,blob,width,height,url:imageURL(blob)},job.target)
      if(job.viaChat&&input.value===job.chatInput){input.value='';clear()}
      forgetWording();lukis();log.scrollTop=log.scrollHeight;input.focus()
      note('Teks ditambah pada versi baharu. Gambar asal dan kredit gambar tidak berubah.')
    },'image/png')
  })
  function note(t){
    e('status').textContent=t;e('status').hidden=!t
  }
  function quota(s){
    const el=e('quota')
    if(!el||!s?.eligible||!Number.isInteger(s.remaining))return
    el.hidden=false
    el.textContent=s.reason==='paused'?'Gambar dijeda sementara. Chat biasa masih tersedia.'
      : 'Kredit gambar bulan ini: '+s.remaining+' / 10'
  }
  function menu(open){
    e('options').hidden=!open;e('plus').setAttribute('aria-expanded',String(open))
  }
  function unattach(){
    if(attachment)URL.revokeObjectURL(attachment.url)
    attachment=null;e('thumb').removeAttribute('src');e('file').value=''
  }
  function clear(){
    fileSequence++;loading=false;unattach();choice=null;draft()
  }
  function reset(){
    forgetWording();epoch++;sequence=0;owner=null;identity=null;pending=false;allowed=false;checking=false;checked=false;e('controls').hidden=true;menu(false);clear()
    for(const card of cards)URL.revokeObjectURL(card.url)
    cards=[];document.querySelectorAll('#log .cv-card').forEach(x=>x.remove());send.removeAttribute('aria-busy');note('')
    if(e('quota')){e('quota').hidden=true;e('quota').textContent=''}
  }
  function ensure(){
    const tag=keadaan?JSON.stringify([keadaan.nama,keadaan.jualan,keadaan.peringkat]):null
    if(owner!==akaunId||identity!==tag){reset();owner=akaunId;identity=tag}
    const signed=Boolean(owner&&tag&&sesiAkaun())
    if(signed&&!checking&&!checked){
      checking=true
      const id=epoch
      mintaAkaun(api).then(a=>{
        if(id!==epoch)return
        allowed=a.status===200&&Boolean(a.data?.available)
        e('controls').hidden=!allowed
        quota(a.data)
        if(a.data?.next_operation==='create')note('Pratonton pemilik: cipta satu gambar dahulu, kemudian sunting hasilnya.')
        if(allowed&&a.data?.provider==='openai')e('note').textContent='Arahan dan lampiran dihantar kepada OpenAI apabila anda menekan Hantar. Jangan lampirkan maklumat sulit. Gambar hasil hanya kekal dalam sesi tab ini.'
      }).catch(()=>{}).finally(()=>{if(id===epoch){checking=false;checked=true}})
    }
    return signed
  }
  function draft(){
    e('draft').hidden=!choice
    e('note').hidden=!choice
    e('thumb').hidden=!attachment
    e('draft-label').textContent=attachment
      ? attachment.name
      : choice?.kind==='edit' ? 'Edit gambar versi '+choice.version
        : choice?.kind==='attach' ? (loading?'Menyediakan pratonton…':'Pilihan gambar belum sedia') : 'Cipta gambar baharu'
  }
  function imageURL(blob){return URL.createObjectURL(blob)}
  async function fileImage(blob){
    const url=imageURL(blob)
    try{const img=new Image();img.src=url;await img.decode();return img}
    finally{URL.revokeObjectURL(url)}
  }
  async function pack(blob){
    const img=await fileImage(blob)
    if(img.naturalWidth*img.naturalHeight>30_000_000)throw Error('Resolusi terlalu besar. Pilih gambar yang lebih kecil.')
    const scale=Math.min(1,1000/Math.max(img.naturalWidth,img.naturalHeight))
    const canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale))
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height)
    for(const q of [.88,.72,.55,.40]){
      const packed=canvas.toDataURL('image/jpeg',q)
      const data=packed.slice(packed.indexOf(',')+1)
      if(data.length<=440_000)return {mime:'image/jpeg',data}
    }
    throw Error('Gambar terlalu besar selepas dikecilkan.')
  }
  function resultBlob(out){
    if(!out||!kinds.has(out.mime)||typeof out.data!=='string'||out.data.length>12_000_000)throw Error('Hasil gambar tidak dapat dibuka.')
    const raw=atob(out.data),bytes=Uint8Array.from(raw,ch=>ch.charCodeAt(0))
    return new Blob([bytes],{type:out.mime})
  }
  function add(host,card){
    const bubble=document.createElement('article')
    bubble.className='gelembung gelembung--penasihat cv-card';bubble.dataset.version=String(card.version)
    const header=document.createElement('p');header.className='penasihat-tanda';header.textContent='Studio Visual · Versi '+card.version
    const p=document.createElement('p');p.textContent=card.brief
    const pic=document.createElement('img');pic.width=card.width;pic.height=card.height;pic.src=card.url;pic.alt='Hasil Copilot untuk arahan: '+card.brief
    const buttons=document.createElement('div');buttons.className='gelembung-aksi'
    const link=document.createElement('a');link.textContent='Muat turun gambar';link.href=card.url;link.download='beshare-visual-'+card.version+'.'+({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[card.blob.type])
    const edit=document.createElement('button');edit.type='button';edit.textContent='Edit versi ini'
    edit.addEventListener('click',()=>{
      if(!ensure()||!cards.includes(card))return
      if(pending)return note('Satu gambar sedang diproses. Tunggu hasil dahulu.')
      clear();choice={kind:'edit',version:card.version};draft();note('');input.focus()
    })
    const wordingButton=document.createElement('button');wordingButton.type='button';wordingButton.textContent='Tambah teks'
    wordingButton.addEventListener('click',()=>{if(cards.includes(card))openWording(card.blob,card)})
    buttons.append(link,edit);if(wording)buttons.append(wordingButton);bubble.append(header,p,pic,buttons);host.append(bubble)
  }
  function begin(host,items){
    if(ensure())for(const card of cards)if(!items.includes(card.anchor))add(host,card)
  }
  function after(host,item){
    if(!owner)return
    for(const card of cards)if(card.anchor===item)add(host,card)
  }
  async function handle(teks,mode,source){
    if(!ensure())return note('Log masuk untuk menggunakan fungsi gambar.')
    const id=epoch, anchor=keadaan.mesej.at(-1), rid=crypto.randomUUID()
    pending=true;send.setAttribute('aria-busy','true')
    try {
      note('Sedang semak akses gambar…')
      const access=await mintaAkaun(api)
      if(id!==epoch||!ensure())return
      quota(access.data)
      if(access.status!==200||!access.data?.available){
        throw Error(access.status===401?'Sesi tamat. Log masuk semula.':'Penjana gambar belum aktif atau kuota telah habis untuk akaun ini. Gambar belum dihantar.')
      }
      if(access.data.next_operation&&access.data.next_operation!==mode){
        throw Error(access.data.next_operation==='create'?'Cipta satu gambar dahulu untuk pratonton ini.':'Sunting satu gambar untuk menamatkan pratonton ini.')
      }
      const photo=mode==='edit'?await pack(source):undefined
      if(id!==epoch||!ensure())return
      note('Sedang menyediakan gambar…')
      const r=await mintaAkaun(api,{method:'POST',badan:{request_id:rid,mode,ratio:'1:1',kind:'product',brief:teks,photo}})
      if(id!==epoch||!ensure())return
      if(access.data?.eligible&&Number.isInteger(r.data?.remaining))quota({eligible:true,remaining:r.data.remaining})
      if(r.status!==200||!r.data?.image)throw Error(r.data?.error||'Gambar tidak siap. Tiada cubaan semula automatik.')
      const blob=resultBlob(r.data.image)
      const decoded=await fileImage(blob)
      if(id!==epoch||!ensure())return
      const card={version:++sequence,brief:teks,anchor,blob,width:decoded.naturalWidth,height:decoded.naturalHeight,url:imageURL(blob)}
      keepCard(card)
      if(input.value.replace(/\s+/g,' ').trim()===teks)input.value=''
      clear();lukis();log.scrollTop=log.scrollHeight
      note('Gambar siap. Sambung dengan arahan baharu untuk edit hasil ini. Gambar kekal dalam sesi tab ini sahaja.')
    }catch(err){
      if(id===epoch)note((err instanceof Error?err.message:'Gambar tidak siap.')+(cards.length?' Gambar sebelumnya kekal.':''))
    }finally{
      if(id===epoch){pending=false;send.removeAttribute('aria-busy')}
    }
  }
  function submit(teks){
    if(!ensure())return false
    if(wording&&addCopy.test(teks)&&(attachment||cards.length||choice?.kind==='edit')){
      if(pending||loading){note('Tunggu gambar sedia dahulu sebelum menambah teks.');return true}
      const selected=choice?.kind==='edit'?cards.find(x=>x.version===choice.version):cards.at(-1)
      const source=attachment?.file??selected?.blob
      if(!source){note('Gambar itu tiada dalam sesi ini. Tambah gambar asal dahulu.');return true}
      openWording(source,attachment?null:selected,readWording(input.value),true)
      return true
    }
    if(!allowed)return false
    const looks=choice||createPrompt.test(teks)||referPrompt.test(teks)||(cards.length&&copyPrompt.test(teks))
    if(!looks&&!pending)return false
    if(pending){note('Satu gambar sedang diproses. Tunggu hasil dahulu.');return true}
    if(sibuk){note('Copilot masih membalas. Cuba semula selepas balasan siap.');return true}
    if(!teks){note('Tulis arahan untuk gambar sebelum menekan Hantar.');return true}
    if(loading||(choice?.kind==='attach'&&!attachment)){note('Pilih gambar yang sah dahulu, atau tekan Buang.');return true}
    const create=choice?.kind==='create'||(!choice&&createPrompt.test(teks))
    const target=choice?.kind==='edit'?cards.find(x=>x.version===choice.version):cards.at(-1)
    const source=attachment?.file??target?.blob
    if(!create&&!source){note('Gambar itu tiada dalam sesi ini. Tambah gambar asal atau pilih Cipta gambar.');return true}
    if(!choice&&(create||source)){
      choice=create?{kind:'create'}:{kind:'edit',version:target?.version}
      draft()
      note('Semak nota privasi di bawah. Tekan Hantar sekali lagi untuk teruskan.')
      return true
    }
    if(!create&&copyPrompt.test(teks)){
      note('Untuk tambah wording, guna Tambah teks. Menggantikan tulisan, harga atau logo yang sudah melekat pada gambar belum disokong. Gambar asal kekal.')
      return true
    }
    handle(teks,create?'create':'edit',source)
    return true
  }
  e('plus').addEventListener('click',()=>{if(ensure())menu(e('options').hidden)})
  e('controls').addEventListener('keydown',event=>{if(event.key==='Escape'&&!e('options').hidden){event.stopPropagation();menu(false);e('plus').focus()}})
  document.addEventListener('pointerdown',event=>{if(!e('controls').contains(event.target))menu(false)})
  e('add').addEventListener('click',()=>{menu(false);if(!pending&&ensure())e('file').click()})
  e('create').addEventListener('click',()=>{menu(false);if(pending||!ensure())return;clear();choice={kind:'create'};draft();note('');input.focus()})
  e('remove').addEventListener('click',()=>{if(!pending){clear();note('');input.focus()}})
  e('file').addEventListener('change',async()=>{
    const file=e('file').files[0]
    if(!file||pending||!ensure())return
    unattach();const id=++fileSequence,cap=epoch
    choice={kind:'attach'};loading=true;draft()
    try{
      if(!kinds.has(file.type)||file.size>10_000_000)throw Error('Pilih PNG, JPEG atau WebP sehingga 10 MB.')
      const img=await fileImage(file)
      if(img.naturalWidth*img.naturalHeight>30_000_000)throw Error('Resolusi terlalu besar. Pilih gambar yang lebih kecil.')
      if(id!==fileSequence||cap!==epoch)return
      const filename=file.name.length>80?file.name.slice(0,76)+'…':file.name
      attachment={file,name:filename,url:imageURL(file)}
      e('thumb').src=attachment.url
      note('');input.focus()
    }catch(err){if(id===fileSequence&&cap===epoch)note(err.message||'Gambar tidak boleh dibaca.')}
    finally{if(id===fileSequence&&cap===epoch){loading=false;draft()}}
  })
  window.addEventListener('storage',ev=>{if(ev.key==='beshare-akaun')reset()})
  window.BeshareChatVisual=Object.freeze({reset,submit,begin,after})
})()
