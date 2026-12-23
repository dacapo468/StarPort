// Optional, local-only acceptance pages. Uses the fixture's own npm lock.
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';

const routes={
  'mail.html':'mail.html',
  'sheet.html':'sheet.html',
  'quill.js':'node_modules/quill/dist/quill.js',
  'quill.css':'node_modules/quill/dist/quill.snow.css',
  'sheet.js':'node_modules/tabulator-tables/dist/js/tabulator.min.js',
  'sheet.css':'node_modules/tabulator-tables/dist/css/tabulator_simple.min.css',
};
const types={html:'text/html',js:'text/javascript',css:'text/css'};
const base='/'+randomBytes(16).toString('hex')+'/';
const files=new Map();
for(const [route,source] of Object.entries(routes)){
  const data=readFileSync(new URL(source,import.meta.url));
  files.set(base+route,{type:types[route.split('.').pop()],data});
}
const csp=[
  "default-src 'none'", "style-src 'self' 'unsafe-inline'", "script-src 'self' 'unsafe-inline'",
  "form-action 'none'", "base-uri 'none'", "connect-src 'none'", "frame-ancestors 'none'",
].join('; ');
const server=createServer((req,res)=>{
  const file=files.get(req.url);
  if(!file||req.headers.host!=='localhost:'+server.address().port||req.method!=='GET'){
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200,{
    'Content-Type':file.type+'; charset=utf-8','Cache-Control':'no-store',
    'Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer',
  });
  res.end(file.data);
});
server.listen(0,'127.0.0.1',()=>{
  const url='http://localhost:'+server.address().port+base;
  console.log('Local fixtures only. Use synthetic data. Press Ctrl+C to stop.');
  console.log('Draft   '+url+'mail.html');
  console.log('Orders  '+url+'sheet.html');
});
