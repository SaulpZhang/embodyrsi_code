// Guard each HTTP request, including follow-up calls inside a single Pi turn.
// Keep Pi's session intact. Estimate text conservatively in UTF-8 bytes and
// charge 512x512 ALFWorld images separately, never as base64 text.
function cost(item:any) {
  let pixels=0;
  const json=JSON.stringify(item,(_,value)=>{
    if(value?.type==="image_url"){ pixels+=1024; return null; }
    return value;
  });
  return Buffer.byteLength(json)+pixels+32;
}

export function fitContext(raw:string, retry=false){
  const {messages,...options}=JSON.parse(raw);
  if(!Array.isArray(messages)) return raw;
  const groups:any[][]=[];
  let first=-1,last=-1,image=-1;
  for(const m of messages){
    // Never separate a tool call from its results, including parallel calls.
    if(m.role!=="tool" || !groups.length) groups.push([]);
    const n=groups.length-1;
    groups[n].push(m);
    if(m.role==="user"){ if(first<0) first=n; last=n; }
    if(Array.isArray(m.content) && m.content.some((p:any)=>p.type==="image_url")) image=n;
  }
  const sizes=groups.map(cost);
  const total=sizes.reduce((a,b)=>a+b,0);
  // Deployed Qwen window. Server-side template/tokenization remains authoritative.
  const free=131072-4096-(options.max_completion_tokens??options.max_tokens??12288)-cost(options);
  const limit=retry?Math.min(free,Math.floor(total*0.65)):free;
  if(total<=limit) return raw;
  const keep=new Set([first,last,image,groups.length-1]);
  let used=0;
  groups.forEach(([msg],i)=>{
    if(msg.role==="system" || msg.role==="developer") keep.add(i);
    if(keep.has(i)) used+=sizes[i];
  });
  for(let i=groups.length-1;i>=0;i--){
    if(keep.has(i)) continue;
    if(used+sizes[i]>limit) break;
    used+=sizes[i];
    keep.add(i);
  }
  const trimmed=groups.filter((_,i)=>keep.has(i)).flat();
  if(trimmed.length===messages.length) return raw;
  return JSON.stringify({...options,messages:trimmed});
}

export async function guardedRequest(raw:string,send:(body:string)=>Promise<Response>){
  const body=fitContext(raw);
  const response=await send(body);
  if(response.status!==400) return response;
  const error=await response.clone().text();
  if(!/context_length_exceeded|exceeds (?:the )?model.s maximum context length|maximum context length is \d+/i.test(error)) return response;
  const shorter=fitContext(body,true);
  if(shorter===body) return response;
  await response.body?.cancel();
  return send(shorter);
}
