(() => {
  'use strict'
  const $ = key => document.getElementById('svl-' + key)
  const dlg = $('dialog'), canvas = $('canvas'), c = canvas.getContext('2d')
  const empty = () => ({title:'',sub:'',gift:'',font:'serif',spacing:'wide',logo:null,bg:null,pairs:[null,null,null,null],demo:false})
  let state=empty(), pending=null, undo=[], nonce=0
  const label={title:'tajuk',sub:'baris kedua',gift:'nama hadiah di ayat tawaran dan lencana',font:'font tajuk',spacing:'jarak produk',logo:'logo',bg:'latar',pairs:'foto produk dan kotak'}
  function text(t,y,size,max=950,x=540,f='Georgia',color='#49261e'){
    if(!t)return
    c.font='bold '+size+'px '+f
    while(c.measureText(t).width>max && size>20)c.font='bold '+(--size)+'px '+f
    c.fillStyle=color;c.textAlign='center';c.fillText(t,x,y,max)
  }
  function fit(img,x,y,w,h,cover=false){
    if(!img)return
    const s=(cover?Math.max:Math.min)(w/img.width,h/img.height)
    const a=img.width*s,b=img.height*s
    c.drawImage(img,x+(w-a)/2,y+(h-b)/2,a,b)
  }
  function sample(label,color,box){
    const img=document.createElement('canvas')
    img.width=240;img.height=box?320:280
    const x=img.getContext('2d'),g=x.createLinearGradient(0,0,240,180)
    g.addColorStop(0,color);g.addColorStop(1,'#51252d')
    x.fillStyle=g;x.beginPath();x.roundRect(24,18,192,img.height-30,box?7:32);x.fill()
    x.font='bold 27px system-ui';x.textAlign='center';x.fillStyle='#fff0e0';x.fillText(label,120,box?92:154,160)
    x.font='bold 18px system-ui';x.fillText(box?'KOTAK':'PRODUK',120,box?120:181)
    return img
  }
  function demo(gift){
    const pair=(name,detail,color,visible)=>({photo:sample(name,color,false),box:sample(detail,color,true),visible})
    return {...empty(),demo:true,title:gift?'3 Produk Pilihan':'Minyak Bunga',
      sub:gift?'1 Set Jimat':'',gift:gift?'Lipstick Collagen':'',
      pairs:[pair('AURA','AURA','#df8666',true),pair('JELLY','JELLY','#d75f79',gift),gift?pair('KRIM','KRIM','#837bb4',true):null,null]}
  }
  function render(){
    const s=pending?.state??state
    const g=c.createLinearGradient(0,0,1080,1080)
    g.addColorStop(0,'#fff4df');g.addColorStop(.55,'#fce1d2');g.addColorStop(1,'#cd8e88')
    c.fillStyle=g;c.fillRect(0,0,1080,1080)
    if(s.bg)fit(s.bg,0,0,1080,1080,true)
    if(s.demo)text('CONTOH · BUKAN JANAAN AI',55,25,900,540,'system-ui')
    fit(s.logo,415,52,250,110)
    const f=s.font==='serif'?'Georgia':'system-ui'
    text(s.title,248,76,930,540,f)
    text(s.sub,329,64,930,540,f)
    const items=s.pairs.filter(p=>p?.visible)
    if(items.length){
      c.fillStyle='#a85f57';c.beginPath();c.ellipse(540,850,440,30,0,0,2*Math.PI);c.fill()
      c.fillStyle='#ecc0a8';c.fillRect(100,803,880,47)
      c.fillStyle='#ffe4ce';c.beginPath();c.ellipse(540,803,440,29,0,0,2*Math.PI);c.fill()
      const stride=(s.spacing==='wide'?900:760)/items.length
      const size=Math.min(300,stride-12)
      items.forEach((p,i)=>{
        const mid=540+(i-(items.length-1)/2)*stride
        if(p.box)fit(p.box,mid-size*.14,383,size*.64,400)
        fit(p.photo,p.box?mid-size*.51:mid-size*.5,470,p.box?size*.65:size,345)
      })
    }
    if(s.gift){
      c.fillStyle='#5f3029';c.fillRect(0,908,1080,172)
      text('Dapat 1 '+s.gift+' Percuma',978,42,698,375,'Georgia','#fff4de')
      c.fillStyle='#f7dfa1';c.fillRect(760,931,280,100)
      text('PERCUMA',969,28,250,900,'system-ui')
      text(s.gift,1004,26,250,900,'system-ui')
    }
    const names=[s.title,s.sub,s.gift?'Dapat 1 '+s.gift+' Percuma · PERCUMA: '+s.gift:'',items.length+' pasangan produk dipaparkan.'].filter(Boolean)
    $('summary').textContent=names.join('\n')
    $('apply').disabled=!pending;$('discard').disabled=!pending;$('export').disabled=!!pending;$('undo').disabled=!!pending||!undo.length
  }
  function sync(){for(const k of ['title','sub','gift','font'])$(k).value=state[k]}
  function say(t){$('status').textContent=t}
  function propose(delta){
    ++nonce
    const keys=Object.keys(delta).filter(k=>delta[k]!==state[k])
    if(!keys.length){pending=null;render();return say('Tiada perubahan.')}
    pending={state:{...state,...delta},keys}
    const kept=['logo','bg','pairs','title','sub','gift','font','spacing'].filter(k=>!keys.includes(k))
    say('Diubah: '+keys.map(k=>label[k]).join(', ')+'.\nKekal: '+kept.map(k=>label[k]).join(', ')+'.')
    render()
  }
  function reset(next){
    ++nonce;state=next;pending=null;undo=[];sync()
    for(const k of ['instruction','photo','box','logo','bg'])$(k).value=''
    say('');render()
  }
  function pairVisibility(i,visible){
    const p=state.pairs[i]
    if(!p)return say('Tiada foto tersimpan untuk Produk '+(i+1)+'.')
    if(p.visible===visible)return say('Tiada perubahan.')
    const pairs=state.pairs.slice();pairs[i]={...p,visible};propose({pairs})
  }
  async function local(file){
    if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10_000_000)throw Error('Pilih PNG, JPEG atau WebP sehingga 10 MB.')
    const url=URL.createObjectURL(file)
    try{
      const img=new Image();img.src=url;await img.decode()
      if(img.naturalWidth*img.naturalHeight>30_000_000)throw Error('Saiz gambar terlalu besar. Pilih gambar lebih kecil.')
      const s=Math.min(1,1280/Math.max(img.naturalWidth,img.naturalHeight))
      const image=document.createElement('canvas')
      image.width=Math.max(1,Math.round(img.naturalWidth*s));image.height=Math.max(1,Math.round(img.naturalHeight*s))
      image.getContext('2d').drawImage(img,0,0,image.width,image.height)
      return image
    }finally{URL.revokeObjectURL(url)}
  }
  $('open').addEventListener('click',()=>{if(!dlg.open){reset(empty());dlg.showModal()}})
  $('close').addEventListener('click',()=>dlg.close())
  dlg.addEventListener('close',()=>reset(empty()))
  window.addEventListener('storage',e=>{if(e.key==='beshare-akaun'&&dlg.open)dlg.close()})
  document.getElementById('sv-dialog')?.addEventListener('close',()=>{if(dlg.open)dlg.close()})
  $('demo-combo').addEventListener('click',()=>reset(demo(false)))
  $('demo-gift').addEventListener('click',()=>reset(demo(true)))
  $('new').addEventListener('click',()=>reset(empty()))
  $('copy').addEventListener('submit',e=>{e.preventDefault();propose(Object.fromEntries(['title','sub','gift','font'].map(k=>[k,$(k).value.trim()])))})
  $('command').addEventListener('submit',e=>{
    e.preventDefault()
    const input=$('instruction').value.trim().replace(/[.!?]+$/,'')
    let m
    if((m=input.match(/^tukar (hadiah|tajuk) kepada\s+(.+)$/i))){
      const k=m[1].toLowerCase()==='hadiah'?'gift':'title'
      if(m[2].length>$(k).maxLength)return say('Teks terlalu panjang. Ringkaskan dan cuba semula.')
      return propose({[k]:m[2]})
    }
    if((m=input.match(/^(pulihkan|sorok) produk ([1-4])$/i)))return pairVisibility(Number(m[2])-1,m[1].toLowerCase()==='pulihkan')
    if(/^rapatkan produk$/i.test(input))return propose({spacing:'close'})
    if(/^luaskan jarak$/i.test(input))return propose({spacing:'wide'})
    say('Arahan itu belum disokong. Cuba salah satu contoh atau gunakan kawalan di atas.')
  })
  $('wide').addEventListener('click',()=>propose({spacing:'wide'}))
  $('closegap').addEventListener('click',()=>propose({spacing:'close'}))
  $('toggle').addEventListener('click',()=>{const i=Number($('slot').value);pairVisibility(i,!state.pairs[i]?.visible)})
  $('pair').addEventListener('click',async()=>{
    const i=Number($('slot').value),photo=$('photo').files[0],box=$('box').files[0],previous=state.pairs[i],id=++nonce
    if(!photo&&!box)return say('Pilih foto produk atau kotak.')
    try {
      const next={photo:photo?await local(photo):previous?.photo,box:box?await local(box):previous?.box,visible:true}
      if(id!==nonce||!dlg.open)return
      if(!next.photo)return say('Pilih juga foto produk untuk pasangan baharu.')
      const pairs=state.pairs.slice();pairs[i]=next;propose({pairs});$('photo').value='';$('box').value=''
    }catch(e){if(id===nonce)say(e.message)}
  })
  for(const k of ['logo','bg'])$(k).addEventListener('change',async()=>{
    const file=$(k).files[0],id=++nonce;if(!file)return
    try{const img=await local(file);if(id===nonce&&dlg.open){propose({[k]:img});$(k).value=''}}catch(e){if(id===nonce)say(e.message)}
  })
  $('apply').addEventListener('click',()=>{if(!pending)return;++nonce;undo.push(state);if(undo.length>5)undo.shift();state=pending.state;pending=null;sync();render();say('Perubahan digunakan.')})
  $('discard').addEventListener('click',()=>{++nonce;pending=null;sync();render();say('Pratonton dibuang.')})
  $('undo').addEventListener('click',()=>{if(!undo.length||pending)return;++nonce;state=undo.pop();sync();render();say('Perubahan terakhir dibatalkan.')})
  $('export').addEventListener('click',()=>{
    if(pending)return
    canvas.toBlob(blob=>{
      if(!blob)return say('PNG tidak dapat disediakan.')
      const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='beshare-poster-berlapis.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000)
    },'image/png')
  })
})()
