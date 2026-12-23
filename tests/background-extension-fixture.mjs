import assert from 'node:assert/strict';
export const ext='a'.repeat(32);
export function extension(pair){
  const [port,code]=pair.split('.');
  const post=async(path,body={},token,headers={})=>{
    const response=await fetch('http://127.0.0.1:'+port+path,{method:'POST',headers:{
      'Content-Type':'application/json','X-Background-Extension':ext,Origin:'chrome-extension://'+ext,
      ...(token?{Authorization:'Bearer '+token}:{}),...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    return {status:response.status,...await response.json()};
  };
  const payload={origin:'https://example.org',family:'Edge',code};
  return {post,payload,async connect(){
    const result=await post('/pair',payload);
    assert.equal(result.status,200);
    return (path,data)=>post(path,data,result.token);
  }};
}
