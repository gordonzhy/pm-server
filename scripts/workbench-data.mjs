import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {loadProjectConfig} from './project-config-v2.mjs';
import {parse as parseLog,timing} from './task-log.mjs';
import { lstat, realpath, stat } from 'node:fs/promises';
import { readRepositoryFile } from './testing-dashboard.mjs';
import { nativePhases, taskPhase } from '../assets/i18n.mjs';

export const statuses = ['待办', '进行中', '待确认', '受阻', '已完成', '已取消'];
const required = ['id','status','priority','boundary','title','dependencies','executor','created_at','modified_at','detail_path'];
export const nativeBackend = 'project-files/1';

export async function hasNativeLedger(root) {
  try {await lstat(path.join(root,'.pm','project.yaml'));return true;}
  catch(error) {if(error.code==='ENOENT')return false;throw error;}
}

export async function nativeSnapshot(project, token=null) {
  const cli=process.env.PM_SERVER_PM_CLI || path.join(process.env.CODEX_HOME || path.join(os.homedir(),'.codex'),'skills','project-manager','scripts','pm-cli.mjs');
  if(!path.isAbsolute(cli) || !(await stat(cli).catch(()=>null))?.isFile()) {
    throw new Error('找不到支持 project-files/1 的 pm-cli；请安装兼容的 project-manager Skill 或配置 PM_SERVER_PM_CLI');
  }
  const request={protocol:nativeBackend,query:'snapshot',repo:project.root,projection:'private-local',snapshot_token:token,input:{}};
  const result=await new Promise((resolve,reject)=>{
    const child=execFile(process.execPath,[cli,'snapshot'],{timeout:10000,maxBuffer:16*1024*1024},(error,stdout)=>{
      let output;
      try {output=JSON.parse(stdout);} catch {reject(new Error('pm-cli 快照查询失败'));return;}
      if(error){
        const conflict=output?.code==='VERSION_CONFLICT' && token;
        const message=conflict?'快照已更新，请刷新工作台后重新打开任务':output?.code==='RECOVERY_REQUIRED'?'账本需要恢复，快照暂不可读取':'pm-cli 快照查询失败';
        reject(Object.assign(new Error(message),{httpStatus:conflict?409:503}));return;
      }
      resolve(output);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(request));
  });
  const model=result?.data?.model;
  if(result?.schema_major!=='1' || result.data?.projection!=='private-local' ||
      typeof result.snapshot!=='string' || !result.snapshot || typeof result.source_revision!=='string' ||
      !Number.isSafeInteger(result.generation) || typeof result.project_id!=='string' ||
      result.project_id!==model?.project?.project_id || typeof model.project.project_name!=='string' ||
      (project.ledgerId && project.ledgerId!==result.project_id) || !Array.isArray(model.rows) || !Array.isArray(model.tasks)) {
    throw new Error('pm-cli 返回的账本身份或快照格式不兼容');
  }
  if(result.stale!==false || result.recovery_required!==false) throw new Error('账本快照已过期或需要恢复，请通过 pm-cli 检查');
  if(token!==null && result.snapshot!==token) throw Object.assign(new Error('快照已更新，请刷新工作台后重新打开任务'),{httpStatus:409});
  const details=new Map(model.tasks.map(detail=>[detail.work_id,detail]));
  const ids=new Set(model.rows.map(row=>row.id));
  const rowsCompatible=model.rows.every(row=>{
    const detail=details.get(row.id);
    return typeof row.id==='string' && row.id && typeof row.title==='string' && typeof row.updated_at==='string' &&
      nativePhases.includes(taskPhase(row.phase)) && ['enabled','paused','revoked'].includes(row.control) &&
      Array.isArray(row.dependencies) && row.dependencies.every(id=>ids.has(id)) &&
      detail?.project_id===result.project_id && detail.scope && Array.isArray(detail.audit);
  });
  if(ids.size!==model.rows.length || details.size!==model.tasks.length || details.size!==ids.size || !rowsCompatible) {
    throw new Error('pm-cli 返回的任务索引与详情不一致');
  }
  const tasks=model.rows.map(row=>{
    const detail=details.get(row.id),candidate=detail.candidates?.find(item=>item.id===row.candidate_id);
    const reviewPassed=row.phase==='accepted'||Boolean(candidate&&detail.decisions?.some(decision=>
      decision.id===row.decision_id&&decision.result==='pass'&&decision.candidate_digest===candidate.digest&&decision.scope_revision===row.scope_revision));
    const phase=taskPhase(row.phase);
    return {id:row.id,title:row.title,status:phase,phase,control:row.control,modified_at:row.updated_at,reviewPassed,
      priority:'',boundary:'',executor:'',created_at:'',dependencies:`[${row.dependencies.join(',')}]`,dependencyIds:row.dependencies,
      project_id:project.id,key:`${project.id}:${row.id}`};
  });
  return {ledgerId:result.project_id,name:model.project.project_name,snapshot:result.snapshot,
    source_revision:result.source_revision,generation:result.generation,tasks,details};
}
export function parseCsv(source) {
  const rows=[]; let row=[], field='', quoted=false, closed=false;
  source=source.replace(/^\uFEFF/,'');
  for(let i=0;i<source.length;i++) {
    const c=source[i];
    if(quoted) {
      if(c==='"' && source[i+1]==='"') { field+='"'; i++; }
      else if(c==='"') { quoted=false; closed=true; }
      else field+=c;
    } else if(c===',' || c==='\n' || (c==='\r' && source[i+1]==='\n')) {
      row.push(field); field=''; closed=false;
      if(c!==',') { if(c==='\r') i++; if(row.some(Boolean)) rows.push(row); row=[]; }
    } else if(c==='"') {
      if(field || closed) throw new Error('CSV 引号格式错误');
      quoted=true;
    } else { if(closed) throw new Error('CSV 引号后有多余字符'); field+=c; }
  }
  if(quoted) throw new Error('CSV 引号未闭合');
  if(field || row.length || closed) { row.push(field); if(row.some(Boolean)) rows.push(row); }
  return rows;
}
export function taskRows(source) {
  const rows=parseCsv(source), headers=rows.shift() || [];
  if(new Set(headers).size!==headers.length || required.some(x=>!headers.includes(x))) throw new Error('CSV 缺少必需字段或字段重复');
  const ids=new Set();
  const tasks=rows.map(row=>{
    if(row.length!==headers.length) throw new Error('CSV 行列数不一致');
    const task=Object.fromEntries(headers.map((h,i)=>[h,row[i]]));
    if(!task.id || ids.has(task.id)) throw new Error(`任务 ID 缺失或重复：${task.id}`);
    ids.add(task.id);
    if(!statuses.includes(task.status)) throw new Error(`任务状态无效：${task.id}`);
    if(!/^\[.*\]$/.test(task.dependencies)) throw new Error(`任务依赖格式错误：${task.id}`);
    task.dependencyIds=task.dependencies.slice(1,-1).split(',').map(x=>x.trim()).filter(Boolean);
    if(new Set(task.dependencyIds).size!==task.dependencyIds.length) throw new Error(`任务依赖重复：${task.id}`);
    if(!task.detail_path || path.isAbsolute(task.detail_path) || task.detail_path.includes('\\') || task.detail_path.split('/').some(x=>!x || x==='.' || x==='..')) throw new Error(`详情路径不安全：${task.id}`);
    return task;
  });
  const byId=new Map(tasks.map(t=>[t.id,t])), visiting=new Set(), visited=new Set();
  function visit(id) {
    if(visiting.has(id)) throw new Error(`任务依赖有环：${id}`);
    if(visited.has(id)) return;
    visiting.add(id);
    for(const dependency of byId.get(id).dependencyIds) {
      if(!byId.has(dependency)) throw new Error(`任务依赖不存在：${dependency}`);
      visit(dependency);
    }
    visiting.delete(id); visited.add(id);
  }
  for(const id of ids) visit(id);
  return tasks;
}
export async function inspectProject(input, checkDetails=true) {
  if(!input || typeof input.csvPath!=='string' || !path.isAbsolute(input.csvPath)) throw new Error('请提供 CSV 的绝对路径');
  const root=await realpath(input.root || path.dirname(input.csvPath));
  if(!(await stat(root)).isDirectory()) throw new Error('仓库根目录不是目录');
  const csvPath=await realpath(input.csvPath);
  const relative=path.relative(root,csvPath).split(path.sep).join('/');
  if(input.backend===nativeBackend || (relative==='TASKS.csv' && await hasNativeLedger(root))) {
    if(relative!=='TASKS.csv') throw new Error('原生账本必须使用项目根目录的 TASKS.csv');
    const snapshot=await nativeSnapshot({...input,root});
    const name=String(input.name || snapshot.name || path.basename(root)).trim();
    const group=String(input.group || '未分组').trim();
    if(!name || name.length>100 || !group || group.length>100) throw new Error('项目名称和分组应为 1–100 个字符');
    return {root,csvPath,csvRelative:relative,name,group,backend:nativeBackend,ledgerId:snapshot.ledgerId,tasks:snapshot.tasks,manager:null};
  }
  const source=await readRepositoryFile(root,relative,'utf8');
  const tasks=taskRows(source);
  if(checkDetails) for(const task of tasks) await readRepositoryFile(root,task.detail_path,'utf8');
  const name=String(input.name || path.basename(root)).trim();
  const group=String(input.group || '未分组').trim();
  if(!name || name.length>100 || !group || group.length>100) throw new Error('项目名称和分组应为 1–100 个字符');
  const config=await loadProjectConfig(root);
  if(!config.ok)throw new Error(config.errors.join('; '));
  return {root,csvPath,csvRelative:relative,name,group,tasks,source,manager:config.config.manager||null};
}
export async function projectSnapshot(project) {
  const loadedAt=new Date().toISOString();
  try {
    if(project.backend===nativeBackend) {
      const {snapshot,source_revision,generation,tasks}=await nativeSnapshot(project);
      return {...project,available:true,loadedAt,snapshot,source_revision,generation,tasks,counts:Object.fromEntries(nativePhases.map(phase=>[phase,tasks.filter(t=>t.phase===phase).length]))};
    }
    const source=await readRepositoryFile(project.root,project.csvRelative,'utf8');
    const tasks=await Promise.all(taskRows(source).map(async task=>{
      let time;
      try {time=timing(task,parseLog(await readRepositoryFile(project.root,task.detail_path,'utf8')),Date.parse(loadedAt));}
      catch {time={available:false,executionMs:null,issues:['任务日志读取失败']};}
      const {segments,...summary}=time;summary.active=segments?.at(-1)?.state==='进行中';
      return {...task,timing:summary,project_id:project.id,key:`${project.id}:${task.id}`};
    }));
    const config=await loadProjectConfig(project.root);
    if(!config.ok)throw new Error(config.errors.join('; '));
    return {...project,manager:config.config.manager||null,available:true,loadedAt,tasks,counts:Object.fromEntries(statuses.map(s=>[s,tasks.filter(t=>t.status===s).length]))};
  } catch(error) { return {...project,available:false,loadedAt,error:error.message,tasks:[],counts:null}; }
}
