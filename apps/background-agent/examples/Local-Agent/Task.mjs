import {createInterface} from 'node:readline/promises';
import {predictor} from './Predict.mjs';
import {openSession} from './Session.mjs';
import {runTask,validTask,taskSteps} from './Actions.mjs';

const model='qwen3.5:4b';
const note=msg=>console.log(msg);
function notify(event){
  const {type,label}=event;
  if(type==='inspect')note('查看 '+event.serial+'   '+event.kind+'   '+event.controls+' 个控件'+
    (event.minimized?'   保持最小化':'')+(event.inactiveTab?'   标签已切走':''));
  if(type==='plan')note('模型请求   '+label);
  if(type==='sent')note('工具已返回   第 '+event.count+' 步   '+label);
  if(type==='refused')note('未发送   '+event.hint);
}
async function main(){
  const controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20*60*1000)]);
  const stop=()=>controller.abort();
  let term,connection;
  const interrupt=()=>stop();
  process.once('SIGINT',interrupt);
  process.once('SIGTERM',interrupt);
  try{
    const flags=process.argv.slice(2);
    if(flags.some(f=>!['--controls-only','--help'].includes(f))){
      note('仅支持 --controls-only 与 --help。');process.exitCode=1;return;
    }
    const controlsOnly=flags.includes('--controls-only');
    note('本机指令   /   Windows 后台操作   /   Ollama '+model);
    note('只连接本机模型。任务和控件信息将交给本机 Ollama，不发送截图。');
    note(controlsOnly?'仅控件模式。服务不取截图，不传坐标。':'如需禁止服务取图，请使用 Controls.cmd 或 --controls-only。');
    note('请使用无敏感信息的窗口。默认逐次确认，在授权面板点紧急停止可随时终止。');
    note('一次一条任务，写入文字须放在双引号内，最多 16 步。不要用于交易、删除、登录或重要提交。');
    note('可用 | 分步，每段一个动作。示例   填入“星港 0042” | 勾选保留草稿 | 进度滑块调到 73');
    if(process.argv.includes('--help'))return;
    const infer=await predictor(signal);
    term=createInterface({input:process.stdin,output:process.stdout});
    term.once('SIGINT',stop);
    term.once('close',stop);
    const task=(await term.question('\n请输入任务，直接回车退出。\n',{signal})).trim();
    if(!task)return;
    if(!validTask(task)){note('仅支持一行普通文字，最多 900 个字符。');process.exitCode=1;return;}
    const parts=taskSteps(task);
    if(parts.length>1){
      note('已分为 '+parts.length+' 步。每步最多执行一个动作。');
      if(!/[|｜]/.test(task)){
        note('根据顺序词分步，请先核对每段含义。分段有误请退出并用 | 指定步骤。');
        parts.forEach((part,i)=>note('  '+(i+1)+'. '+part));
      }
    }
    note('请在本机面板选择目标并授权。首次操作桌面应用需先下载运行库。');
    note('推荐保留逐次确认。请勿勾选兼容还原，若勾选将直接停止。');
    connection=await openSession(signal,stop,{controlsOnly});
    const opts=await connection.ready;
    signal.throwIfAborted();
    note('授权就绪   '+(opts.auto?'自动批准':'逐次确认')+(opts.read?'   可读原文':'')+(opts.edit?'   可核对并修改原文':''));
    const answer=await term.question('请核对面板中的目标和权限。可以先最小化目标。按回车开始，输入其他内容退出。\n',{signal});
    if(answer!=='')return;
    const result=await runTask({...connection,task,signal,infer,notify});
    const reasons={limit:'已达上限或没有合适的工具。',steps_dispatched:'已按分段顺序派发。',early_stop:'模型在完成所有步骤前停止。',model_stopped:'模型已停止请求动作。'};
    if(result.reason==='early_stop'||result.reason==='limit')process.exitCode=1;
    note(reasons[result.reason]+'工具共返回 '+result.executed+' 步，已拦截 '+result.errors+' 次参数错误。');
    note('请核对目标程序的实际结果。程序没有根据模型回复判定成功。');
  }catch(e){
    if(signal.aborted)note(signal.reason?.name==='TimeoutError'?'任务等待超时。':'已收到停止信号，授权面板或本次连接已关闭。');
    else if(e.publicMessage)note(e.publicMessage);
    note('本次指令已停止。请先核对目标和已执行的动作。');
    process.exitCode=1;
  }finally{
    try{await connection?.close();}
    catch{note('未能确认驱动退出，请检查目标及授权面板。');process.exitCode=1;}
    term?.close();stop();
  }
}
if(import.meta.main)await main();
