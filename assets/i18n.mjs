// Node consumers keep canonical Chinese values; only the browser installs a UI locale.
export const t=value=>globalThis.PMI18n?.t(value)??value;
export const ui=(strings,...values)=>globalThis.PMI18n?.ui(strings,...values)??String.raw({raw:strings},...values);
export const locale=()=>globalThis.PMI18n?.locale||'zh-CN';
export const message=value=>globalThis.PMI18n?.message(value)??value;
export const enumLabel=value=>t(value);

const phases={proposed:['拟议','Proposed'],planned:['已规划','Planned'],executing:['执行中','Executing'],reviewing:['验收中','In review'],completed:['已完成','Completed'],cancelled:['已取消','Cancelled']};
const controls={enabled:['启用','Enabled'],paused:['已暂停','Paused'],revoked:['已撤权','Revoked']};
export const nativePhases=Object.keys(phases);
export const taskPhase=phase=>phase==='accepted'?'reviewing':phase==='closed'?'completed':phase;
export const statusFilterValue=status=>status==='已完成'?'completed':status==='已取消'?'cancelled':status;
export const isNativeTask=task=>task.status===task.phase&&nativePhases.includes(task.phase);
export const phaseLabel=(phase,lang=locale())=>Object.hasOwn(phases,phase)?phases[phase][lang.startsWith('zh')?0:1]:phase;
export const controlLabel=(control,lang=locale())=>Object.hasOwn(controls,control)?controls[control][lang.startsWith('zh')?0:1]:control;
export const taskStatusLabel=status=>Object.hasOwn(phases,status)?phaseLabel(status):t(status);
