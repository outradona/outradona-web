/* Outra Dona — ponte entre a app e o Supabase (versão no domínio outradona.pt/app).
   Imita window.claude.use(...) para a mesma app funcionar aqui e dentro do Claude. */
(function(){
const URL_='https://omvwffdfkxprkhlyglxl.supabase.co';
const KEY='sb_publishable_R4Sg7fhwThLngjsJKg6K-w_27JiG2Hk';
const sb=window.supabase.createClient(URL_,KEY,{auth:{persistSession:true,detectSessionInUrl:true}});
window.__sb=sb;
const toB64=b=>new Promise((res,rej)=>{const f=new FileReader();f.onload=()=>res(String(f.result).split(',')[1]);f.onerror=rej;f.readAsDataURL(b)});

/* ---- base de dados: coleções como na app do Claude ---- */
function collection(col){
  return {
    onSnapshot(cb,err){
      let docs=new Map();
      const emit=()=>cb({docs:[...docs.values()].map(r=>({id:r.id,data:()=>r.data}))});
      sb.from('docs').select('id,data').eq('col',col).then(({data,error})=>{
        if(error){err&&err(error);return}
        for(const r of data)docs.set(r.id,r);emit();
      });
      sb.channel('docs-'+col).on('postgres_changes',{event:'*',schema:'public',table:'docs',filter:'col=eq.'+col},p=>{
        if(p.eventType==='DELETE'){docs.delete(p.old.id)}else{docs.set(p.new.id,{id:p.new.id,data:p.new.data})}
        emit();
      }).subscribe();
      return ()=>{};
    },
    doc(id){return {
      async set(o){const {error}=await sb.from('docs').upsert({col,id,data:o,updated_at:new Date().toISOString()});if(error)throw error},
      async delete(){const {error}=await sb.from('docs').delete().eq('col',col).eq('id',id);if(error)throw error}
    }}
  };
}

/* ---- fotos: bucket público «fotos»; o id é o endereço público ---- */
const assets={
  async upload(blob){
    const ext=(blob.type||'image/jpeg').split('/')[1].replace('jpeg','jpg');
    const path=new Date().toISOString().slice(0,10)+'/'+crypto.randomUUID()+'.'+ext;
    const {error}=await sb.storage.from('fotos').upload(path,blob,{contentType:blob.type||'image/jpeg',cacheControl:'31536000'});
    if(error)throw error;
    const url=sb.storage.from('fotos').getPublicUrl(path).data.publicUrl;
    return {id:url,url,sizeBytes:blob.size,contentType:blob.type};
  },
  async list(){return {assets:[],usage:{}}},
  async delete(){}
};

/* ---- IA: função «ia» no Supabase, com a chave da Anthropic guardada lá ---- */
async function chamar(prompt,opts){
  opts=opts||{};
  const imgs=[];for(const b of (opts.images||[]))imgs.push({data:await toB64(b),type:b.type||'image/jpeg'});
  const {data,error}=await sb.functions.invoke('ia',{body:{prompt,images:imgs,tier:opts.modelTier==='fast'?'fast':'default',max_tokens:opts.maxTokens||3500}});
  if(error){let m='';try{const c=await error.context.json();m=c.message||c.error}catch(e){}
    const e=new Error(m||error.message);if(/429/.test(String(error.context&&error.context.status)))e.code='rate_limited';throw e}
  return {text:data.text||''};
}
const sample=Object.assign((p,o)=>chamar(p,o),{
  async json(p,o){const r=await chamar(p+'\n\nResponde apenas com JSON válido, sem texto à volta.',o);return r.text},
  async limits(){return {images:true}}
});

/* ---- ditado: reconhecimento de voz do próprio navegador ---- */
function ditado(){
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(!SR)return null;
  let r=null;const h={p:[],f:[],s:[]};const fire=(k,v)=>h[k].forEach(f=>f(v));
  return {
    onPartial:f=>h.p.push(f),onFinal:f=>h.f.push(f),onState:f=>h.s.push(f),
    async start(){r=new SR();r.lang='pt-PT';r.interimResults=true;r.continuous=false;
      r.onresult=e=>{const x=e.results[e.results.length-1];(x.isFinal?fire('f',{text:x[0].transcript}):fire('p',{text:x[0].transcript}))};
      r.onend=()=>fire('s',{state:'idle'});r.onerror=()=>fire('s',{state:'idle'});r.start();fire('s',{state:'listening'})},
    async stop(){r&&r.stop()}
  };
}

let pronto;
window.claude={use(n){return pronto.then(()=>({db:{collection},assets,sample,dictation:ditado()}[n]||null))}};

/* ---- entrada: só a equipa (email na tabela «equipa») — PIN ou link por email ---- */
function pedirPin(user){
  return new Promise(res=>{
    const g=document.createElement('div');g.id='entrada';
    g.innerHTML='<div class="ent-in"><img src="/img/icone.svg" alt="" width="72" height="72"><h1>Cria o teu PIN</h1><p>Da próxima vez entras só com o email e este PIN, sem esperar pelo email. Usa pelo menos 6 algarismos.</p><form><input type="password" inputmode="numeric" pattern="[0-9]{6,12}" minlength="6" maxlength="12" required placeholder="PIN (6 a 12 algarismos)" autocomplete="new-password"><input type="password" inputmode="numeric" required placeholder="Repete o PIN" autocomplete="new-password"><button>Guardar PIN</button></form><p class="msg"></p><p style="text-align:center"><a href="#" class="saltar">Agora não</a></p></div>';
    document.body.appendChild(g);const msg=g.querySelector('.msg');const [a,b]=g.querySelectorAll('input');
    g.querySelector('.saltar').onclick=e=>{e.preventDefault();g.remove();res()};
    g.querySelector('form').onsubmit=async e=>{e.preventDefault();
      if(a.value!==b.value){msg.textContent='Os dois PIN não são iguais.';return}
      if(/^(\d)\1+$/.test(a.value)||'0123456789'.includes(a.value)||'9876543210'.includes(a.value)){msg.textContent='Esse PIN é fácil de adivinhar. Escolhe outro.';return}
      const {error}=await sb.auth.updateUser({password:a.value,data:{pin:true}});
      if(error){msg.textContent='Não foi possível guardar: '+error.message;return}
      g.remove();res()};
  });
}
pronto=new Promise(async resolve=>{
  const ok=async()=>{for(let i=0;i<3;i++){const {data,error}=await sb.rpc('e_equipa');if(!error)return data===true;await new Promise(r=>setTimeout(r,1500))}return null};
  const fim=async s=>{let novo=false;try{novo=localStorage.getItem('od-novopin')==='1';localStorage.removeItem('od-novopin')}catch(e){}if(novo||!(s.user.user_metadata||{}).pin)await pedirPin(s.user);resolve();sb.auth.onAuthStateChange(ev=>{if(ev==='SIGNED_OUT')location.reload()})};
  const {data:{session}}=await sb.auth.getSession();
  if(session){const v=await ok();if(v===true){await fim(session);return}if(v===null){document.body.insertAdjacentHTML('beforeend','<div id="entrada"><div class="ent-in"><h1>Outra Dona</h1><p>Sem ligação ao servidor. Verifique a internet e volte a abrir a app.</p><button onclick="location.reload()">Tentar outra vez</button></div></div>');return}}
  let modo='pin';const lembrado=(()=>{try{return localStorage.getItem('od-email')||''}catch(e){return ''}})();
  const g=document.createElement('div');g.id='entrada';document.body.appendChild(g);
  const draw=(aviso)=>{
    g.innerHTML='<div class="ent-in"><img src="/img/icone.svg" alt="" width="72" height="72"><h1>Outra Dona</h1><p>'+(modo==='pin'?'Entra com o teu email e o teu PIN.':'Escreve o teu email e recebes um link para entrar.')+'</p><form><input type="email" required placeholder="o.teu@email.pt" autocomplete="email">'+(modo==='pin'?'<input type="password" inputmode="numeric" required placeholder="PIN" autocomplete="current-password">':'')+'<button>'+(modo==='pin'?'Entrar':'Enviar link')+'</button></form><p class="msg"></p><p style="text-align:center;margin:10px 0 0"><a href="#" class="troca">'+(modo==='pin'?'Primeira vez ou esqueceste o PIN? Entrar por email':'Já tenho PIN')+'</a></p></div>';
    const [em,pin]=g.querySelectorAll('input');em.value=lembrado;const msg=g.querySelector('.msg');if(aviso)msg.textContent=aviso;
    g.querySelector('.troca').onclick=e=>{e.preventDefault();modo=modo==='pin'?'link':'pin';draw()};
    g.querySelector('form').onsubmit=async e=>{e.preventDefault();const email=em.value.trim();try{localStorage.setItem('od-email',email)}catch(x){}
      if(modo==='pin'){msg.textContent='A entrar…';const {error}=await sb.auth.signInWithPassword({email,password:pin.value});
        if(error)msg.textContent='Email ou PIN errados. Se ainda não criaste PIN, entra por email.';return}
      try{localStorage.setItem('od-novopin','1')}catch(x){}const {error}=await sb.auth.signInWithOtp({email,options:{emailRedirectTo:location.origin+'/app/',shouldCreateUser:true}});
      msg.textContent=error?'Não foi possível enviar: '+error.message:'Link enviado para '+email+'. Abre o email neste aparelho.'};
  };
  draw(session?'Este email ('+session.user.email+') não faz parte da equipa.':'');
  if(session)await sb.auth.signOut();
  let feito=false;
  sb.auth.onAuthStateChange(async(ev,s)=>{if(feito||!s)return;if(await ok()===true){feito=true;g.remove();await fim(s)}else{await sb.auth.signOut();modo='link';draw('Este email não faz parte da equipa.')}});
});
})();
