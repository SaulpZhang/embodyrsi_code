import {createHash} from "node:crypto";
import {existsSync,readFileSync,renameSync,writeFileSync} from "node:fs";
import type {ToolDefinition} from "@mariozechner/pi-coding-agent";

// One chronological transcript, independent of prompt truncation and summary calls.
export function trajectory(dir:string,system:string,definitions:ToolDefinition[]){
  const tools=definitions.map(({name,description,parameters})=>({
    type:"function",function:{name,description,parameters}
  }));
  const messages:any[]=[{role:"system",content:system.replaceAll(dir,"/work")}];
  const images=new Map<string,string>();
  function image(part:any,frame?:string){
    const bytes=Buffer.from(part.data,"base64");
    // Resolve the observation before consulting the content cache.
    if(typeof frame==="string" && /^\d+\.png$/.test(frame) && existsSync(dir+"/../"+frame) &&
        readFileSync(dir+"/../"+frame).equals(bytes))
      return {type:"image_url",image_url:{url:"../"+frame}};
    const hash=createHash("sha256").update(bytes).digest("hex");
    let url=images.get(hash);
    if(!url){
      const ext=({ "image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"} as Record<string,string>)[part.mimeType]??"bin";
      url="image-"+hash+"."+ext;
      if(!existsSync(dir+"/"+url)) writeFileSync(dir+"/"+url,bytes,{mode:0o600});
      images.set(hash,url);
    }
    return {type:"image_url",image_url:{url}};
  }
  function add(m:any){
    if(!["user","assistant","toolResult"].includes(m.role)) return;
    const out:any={role:m.role==="toolResult"?"tool":m.role};
    if(out.role==="tool") out.tool_call_id=m.toolCallId;
    const parts:any[]=[];
    let frame:string|undefined;
    for(const p of typeof m.content==="string"?[{type:"text",text:m.content}]:m.content){
      if(p.type==="text"){
        // User turns end with compact JSON after an optional instruction prefix.
        const text=p.text;
        const split=m.role==="user" ? text.lastIndexOf("\n\n{") : -1;
        try{frame=JSON.parse(split<0?text:text.slice(split+2))?.frame??frame;}catch{/* plain text */}
        parts.push({type:"text",text:p.text});
      } else if(p.type==="image") parts.push(image(p,frame));
      else if(p.type==="thinking") out.reasoning_content=(out.reasoning_content??"")+p.thinking;
      else if(p.type==="toolCall") (out.tool_calls??=[]).push({
        id:p.id,type:"function",function:{name:p.name,arguments:JSON.stringify(p.arguments)}
      });
    }
    out.content=parts.length===1 && parts[0].type==="text"?parts[0].text:parts.length?parts:null;
    messages.push(out);
  }
  function save(){
    const path=dir+"/trajectory.json";
    writeFileSync(path+".tmp",JSON.stringify({tools,messages},null,2)+"\n",{mode:0o600});
    renameSync(path+".tmp",path);
  }
  return {add,save};
}
