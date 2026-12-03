import * as pi from "/node_modules/@mariozechner/pi-coding-agent/dist/index.js";
let input="";
for await(const buf of process.stdin) input+=buf;
const {name,args}=JSON.parse(input);
const factories=[pi.createReadTool,pi.createWriteTool,pi.createEditTool,pi.createBashTool,pi.createFindTool,pi.createGrepTool,pi.createLsTool];
try {
  const tool=factories.map(make=>make("/work")).find(t=>t.name===name);
  const result=await tool.execute("private",args);
  process.stdout.write(JSON.stringify({result}));
} catch(e) { process.stdout.write(JSON.stringify({error:String(e)})); }

