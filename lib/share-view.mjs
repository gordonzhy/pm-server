import {createHmac} from 'node:crypto';
import {nativeBackend,statuses} from '../scripts/workbench-data.mjs';
import {nativePhases,phaseLabel} from '../assets/i18n.mjs';

// Share IDs are private salts: aliases remain stable for one share, not across shares.
export function sharedProjectId(principal,id){
 const hex=createHmac('sha256',principal.shareId).update('project:'+id).digest('hex').slice(0,32);
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
export function shareView(data,principal,index=0){
 const id=sharedProjectId(principal,data.id);
 const native=data.backend===nativeBackend;
 const taskId=value=>'TASK-'+createHmac('sha256',principal.shareId).update(data.id+':task:'+value).digest('hex').slice(0,16);
 const tasks=(data.available?data.tasks:[]).map(task=>{
  const alias=taskId(task.id),dependencyIds=(task.dependencyIds||[]).map(taskId);
  const priority=/^P[0-3]$/.test(task.priority)?task.priority:native?'':'P2';
  const lifecycle=native?{status:task.phase,phase:task.phase}:{status:statuses.includes(task.status)?task.status:'待办'};
  return {id:alias,project_id:id,key:`${id}:${alias}`,title:'Shared task',...lifecycle,priority,boundary:'Shared progress',executor:'',created_at:'',modified_at:'',dependencies:'['+dependencyIds.join(',')+']',dependencyIds,detail_path:`shared-tasks/${alias}.md`};
 });
 return {id,name:`Shared project ${index+1}`,group:'Shared projects',available:!!data.available,tasks,...(native?{backend:nativeBackend}:{}),counts:Object.fromEntries((native?nativePhases:statuses).map(s=>[s,tasks.filter(t=>t.status===s).length])),...(!data.available?{error:'项目暂时不可读取'}:{})};
}
export function shareCsv(view){
 const fields=['id','status','priority','boundary','title','dependencies','executor','created_at','modified_at','detail_path'];
 return [fields,...view.tasks.map(task=>fields.map(key=>task[key]))].map(row=>row.map(value=>'"'+String(value).replaceAll('"','""')+'"').join(',')).join('\n')+'\n';
}
export function shareDetail(task){return `# Shared task\n\n${task.phase?`Phase: ${phaseLabel(task.phase,'en')}`:`Status: ${task.status}`}\n\nPriority: ${task.priority}\n\nOnly de-identified progress is shared. Original task content, logs and files are private.\n`;}
