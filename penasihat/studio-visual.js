(() => {
  'use strict'
  const $ = id => document.getElementById('sv-' + id)
  const panel=$('dialog'), form=$('form'), canvas=$('canvas'), ctx=canvas.getContext('2d')
  const api='/api/akaun/copilot/studio-visual'
  let image=null, logo=null, sample=false, busy=false, run=0, allowed=false, revision=null
  const sizes={'1:1':[1080,1080],'4:5':[1080,1350],'9:16':[1080,1920]}
  const notice=t=>$('status').textContent=t
  function mode(){
    const edit=$('mode').value==='edit'
    $('photo-label').hidden=!edit
    $('photo').required=edit&&!revision
    $('brief-label').querySelector('span').textContent=edit?'Apa yang anda mahu ubah?':'Apa yang anda nak hasilkan?'
    $('brief').placeholder=edit?'Contoh: Tukar latar kepada cahaya studio, kekalkan produk.':'Contoh: Latte ais, cahaya pagi, latar coklat gelap.'
  }
  async function allowance() {
    const id=run
    try{
      const r=await mintaAkaun(api)
      if(id!==run||!panel.open)return
      allowed=Boolean(r.status===200&&r.data?.available)
      $('limit').textContent=allowed ? 'Percubaan berbaki: '+r.data.remaining+'. Gambar asal dihantar kepada pembekal AI hanya apabila anda menekan Jana visual.' : 'Penjana AI belum aktif. Cuba contoh untuk uji teks, harga, logo dan eksport tanpa kos.'
    }catch{if(id===run&&panel.open){allowed=false;$('limit').textContent='Kuota tidak dapat disemak. Contoh masih tersedia.'}}
    if(id===run&&panel.open)$('generate').disabled=!allowed||busy
  }
  function cover(img,x,y,w,h){const z=Math.max(w/img.naturalWidth,h/img.naturalHeight);const a=img.naturalWidth*z,b=img.naturalHeight*z;ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();ctx.drawImage(img,x+(w-a)/2,y+(h-b)/2,a,b);ctx.restore()}
  function words(text,x,y,width,start,weight){
    if(!text.trim())return
    let size=start
    do {ctx.font=weight+' '+size+'px system-ui';size-=2} while(ctx.measureText(text).width>width&&size>22)
    ctx.fillText(text,x,y,width)
  }
  function draw(){
    if(!sample&&!image)return
    const [w,h]=sizes[$('ratio').value]
    canvas.width=w;canvas.height=h
    if(image&&!sample)cover(image,0,0,w,h)
    if(sample){
      const g=ctx.createLinearGradient(0,0,w,h);g.addColorStop(0,'#241330');g.addColorStop(.65,'#452037');g.addColorStop(1,'#110e21');ctx.fillStyle=g;ctx.fillRect(0,0,w,h)
      const glow=ctx.createRadialGradient(w*.65,h*.36,35,w*.65,h*.36,470)
      glow.addColorStop(0,'#e99b6c');glow.addColorStop(.48,'#995978');glow.addColorStop(1,'#29152c');ctx.fillStyle=glow;ctx.fillRect(0,0,w,h*.71)
      ctx.save();ctx.translate(w*.61,h*.37);ctx.rotate(-.10);ctx.fillStyle='#f9dcc1';ctx.beginPath();ctx.roundRect(-155,-205,310,390,[22,22,87,87]);ctx.fill()
      const coffee=ctx.createLinearGradient(0,-170,0,190);coffee.addColorStop(0,'#6e3729');coffee.addColorStop(1,'#dab18b')
      ctx.fillStyle=coffee;ctx.beginPath();ctx.roundRect(-135,-163,270,330,[16,16,70,70]);ctx.fill()
      for(let k=0;k<6;k++){ctx.save();ctx.translate(-68+(k%3)*67,-130+Math.floor(k/3)*69);ctx.rotate((k-2)*.24);ctx.fillStyle='rgba(255,239,221,.42)';ctx.beginPath();ctx.roundRect(-27,-28,53,55,10);ctx.fill();ctx.restore()}
      ctx.fillStyle='#ffe9d3';ctx.fillRect(62,-290,23,124); ctx.restore()
    }
    const title=$('title').value.trim(),price=$('price').value.trim(),cta=$('cta').value.trim()
    if(title||price||cta){
      const fade=ctx.createLinearGradient(0,h*.58,0,h);fade.addColorStop(0,'#100e1b00');fade.addColorStop(.32,'#100e1bd9');fade.addColorStop(1,'#100e1b');ctx.fillStyle=fade;ctx.fillRect(0,h*.58,w,h*.42)
      ctx.fillStyle='#fff4ed';words(title,72,h*.77,932,86,750)
      ctx.fillStyle='#ffd2ad';words(price,73,h*.86,932,58,720)
      ctx.fillStyle='#eee8ff';words(cta,73,h*.94,932,36,600)
    }
    if(logo){const s=Math.min(180/logo.naturalWidth,96/logo.naturalHeight);ctx.drawImage(logo,48,48,logo.naturalWidth*s,logo.naturalHeight*s)}
    if(sample){ctx.fillStyle='#f5dcf3';words('CONTOH · BUKAN JANAAN AI',49,h*.085,700,24,700)}
    canvas.hidden=false;$('empty').hidden=true;$('layer').hidden=false
  }
  function loadImage(src){return new Promise((ok,fail)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=()=>fail(Error('Gambar tidak boleh dibaca.'));i.src=src})}
  async function readPhoto(file,max=10_000_000){
    if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>max)throw Error('Pilih JPEG, PNG atau WebP yang tidak melebihi 10 MB.')
    const url=URL.createObjectURL(file)
    try{return await loadImage(url)}finally{URL.revokeObjectURL(url)}
  }
  async function packed(file){
    const img=await readPhoto(file)
    const tmp=document.createElement('canvas'),s=Math.min(1,1000/Math.max(img.naturalWidth,img.naturalHeight))
    tmp.width=Math.max(1,Math.round(img.naturalWidth*s));tmp.height=Math.max(1,Math.round(img.naturalHeight*s))
    const c=tmp.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,tmp.width,tmp.height);c.drawImage(img,0,0,tmp.width,tmp.height)
    for(const q of [.88,.72,.55,.4]){const url=tmp.toDataURL('image/jpeg',q);if(url.length<440000)return {mime:'image/jpeg',data:url.split(',')[1]}}
    throw Error('Gambar terlalu besar selepas dikecilkan. Cuba gambar yang lebih kecil.')
  }
  $('open').addEventListener('click',()=>{if(!panel.open){panel.showModal();mode();allowance()}})
  $('close').addEventListener('click',()=>panel.close())
  panel.addEventListener('close',()=>{run++;busy=false;allowed=false;sample=false;revision=null;image=null;logo=null;form.reset();for(const k of ['title','price','cta','logo'])$(k).value='';canvas.hidden=true;canvas.width=1;canvas.height=1;$('empty').hidden=false;$('layer').hidden=true;notice('')})
  $('mode').addEventListener('change',mode)
  $('generate').disabled=true
  window.addEventListener('storage',e=>{if(e.key==='beshare-akaun'&&panel.open)panel.close()})
  $('prices').addEventListener('click',()=>{panel.close();document.getElementById('harga-open').click()})
  $('demo').addEventListener('click',()=>{if(busy)return;sample=true;$('title').value='Latte Ais';$('price').value='RM8.00';$('cta').value='Tempah di WhatsApp';draw();notice('Ini contoh. Cuba ubah tajuk, harga atau logo, kemudian muat turun PNG.')})
  for(const k of ['title','price','cta','ratio'])$(k).addEventListener('input',draw)
  $('logo').addEventListener('change',async()=>{const id=run;try{const item=$('logo').files[0];const next=item?await readPhoto(item):null;if(id!==run)return;logo=next;draw()}catch(e){if(id===run)notice(e.message)}})
  $('download').addEventListener('click',()=>{canvas.toBlob(blob=>{if(!blob)return;const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=sample?'beshare-contoh-poster.png':'beshare-studio-visual.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),4000)},'image/png')})
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(!allowed||busy)return
    const id=++run, edit=$('mode').value==='edit'; busy=true;$('generate').disabled=true
    try{
      notice('Sedang menyediakan gambar…')
      const photo=edit?($('photo').files[0]?await packed($('photo').files[0]):revision):undefined
      if(id!==run)return
      if(edit&&!photo)throw Error('Pilih satu gambar asal.')
      const r=await mintaAkaun(api,{method:'POST',badan:{request_id:crypto.randomUUID(),mode:$('mode').value,ratio:$('ratio').value,kind:$('kind').value,brief:$('brief').value,photo}})
      if(id!==run)return
      if(r.status!==200||!r.data?.image)throw Error(r.data?.error||'Visual tidak berjaya disediakan. Semak kuota sebelum mencuba semula.')
      const out=r.data.image
      if(!['image/png','image/jpeg','image/webp'].includes(out.mime))throw Error('Format hasil tidak disokong.')
      const next=await loadImage('data:'+out.mime+';base64,'+out.data)
      if(id!==run)return
      image=next;sample=false;revision=null;draw()
      const blob=await (await fetch(next.src)).blob()
      const compressed=await packed(new File([blob],'visual',{type:out.mime})).catch(()=>null)
      if(id===run){revision=compressed;mode(); notice('Visual siap. Semak produk, tajuk dan harga sebelum muat turun.')}
    }catch(err){if(id===run)notice(err.message||'Permintaan tidak dapat diselesaikan.')}
    finally{if(id===run){busy=false;allowance()}}
  })
})()
