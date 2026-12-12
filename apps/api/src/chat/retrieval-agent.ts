import { createHash } from 'node:crypto';
import { ChatTools, type ToolCall, type ToolResult, toolDescriptions } from './chat.tools';

export const retrievalLimits = Object.freeze({ rounds: 4, calls: 8, noProgressRounds: 2, retrievalMs: 180_000, requestMs: 300_000 });
export interface InventoryRequest { tenderId: string; documentId?: string; itemIds?: string[]; itemQuery?: string; lotNumber?: string; includeRequirements: boolean }
export interface Observation { call: ToolCall; result?: ToolResult; error?: string }
export interface RetrievalState {
  observations: Observation[]; inventory: InventoryRequest | null;
  rounds: number; toolCalls: number; stopReason: string | null; narrative: boolean;
}
export interface InventoryCoverage {
  totalItems: number; returnedItems: number; totalRequirements: number; returnedRequirements: number;
  requirementsRequested: boolean; complete: boolean;
}
export const inventoryFilters = (request: InventoryRequest) => {
  const { includeRequirements: _, ...filters } = request;
  return filters;
};
const canonical = (value: unknown): string => JSON.stringify(value, (key, item) =>
  ['itemIds','tenderIds'].includes(key)&&Array.isArray(item)?[...new Set(item)].sort():item && typeof item==='object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item);

export function inventoryRows(tools: ChatTools, state: RetrievalState) {
  if (!state.inventory) return null;
  const manifest=tools.inventoryManifest(inventoryFilters(state.inventory));
  const items=new Map<string,Record<string,unknown>>(), requirements=new Map<string,Record<string,unknown>>();
  const target=canonical(inventoryFilters(state.inventory));
  for(const observation of state.observations) {
    const result=observation.result; if(!result)continue;
    if(result.tool==='getTenderItems') {
      const {offset:_,...filter}=result.args;
      if(canonical(filter)!==target)continue;
      for(const row of result.rows)if(manifest.itemIds.includes(String(row.id)))items.set(String(row.id),row);
    }
    if(result.tool==='getItemRequirements')for(const row of result.rows)if(manifest.requirementIds.includes(String(row.id)))requirements.set(String(row.id),row);
  }
  const coverage: InventoryCoverage={totalItems:manifest.itemIds.length,returnedItems:items.size,totalRequirements:manifest.requirementIds.length,
    returnedRequirements:requirements.size,requirementsRequested:state.inventory.includeRequirements,
    complete:items.size===manifest.itemIds.length&&(!state.inventory.includeRequirements||requirements.size===manifest.requirementIds.length)};
  return {items:manifest.itemIds.flatMap(id=>items.has(id)?[items.get(id)!]:[]),
    requirements:manifest.requirementIds.flatMap(id=>requirements.has(id)?[requirements.get(id)!]:[]),coverage};
}

export function plannerObservations(state: RetrievalState) {
  return state.observations.map(({call,result,error})=>({call,error,...(result?{
    coverage:result.coverage,previewOnly:result.tool==='getItemRequirements'||result.tool==='readDocumentPages'||result.tool==='searchTenderPassages',
    rows:(result.tool==='getItemRequirements'?result.rows.slice(0,12):result.rows).map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>
      [key,typeof value==='string'&&value.length>1200?value.slice(0,1200)+' [preview shortened]':value]))),
  }:{})}));
}

function parsePlan(source: string) {
  const plan=JSON.parse(source) as {calls?: ToolCall[];finish?:boolean;inventory?:InventoryRequest|null;narrative?:boolean};
  if(!plan||typeof plan!=='object'||Array.isArray(plan)||typeof plan.finish!=='boolean'||!Array.isArray(plan.calls)||plan.calls.length>retrievalLimits.calls
    ||plan.calls.some(call=>!call||typeof call!=='object'||!Object.hasOwn(toolDescriptions,call.tool)||!call.args||typeof call.args!=='object'||Array.isArray(call.args)))throw new Error('Invalid retrieval plan');
  if(plan.inventory!=null) {
    const request=plan.inventory;
    if(typeof request!=='object'||Array.isArray(request)||typeof request.tenderId!=='string'||typeof request.includeRequirements!=='boolean')throw new Error('Invalid inventory request');
  }
  if(plan.narrative!==undefined&&typeof plan.narrative!=='boolean')throw new Error('Invalid narrative request');
  return {calls:plan.calls,finish:plan.finish,inventory:plan.inventory??null,narrative:plan.narrative??false};
}

export async function retrieve(tools: ChatTools, plan: (state: RetrievalState, signal: AbortSignal)=>Promise<string>, cancellation: AbortSignal, onTool?: (tool: ToolCall['tool'])=>Promise<void>): Promise<RetrievalState> {
  const state:RetrievalState={observations:[],inventory:null,rounds:0,toolCalls:0,stopReason:null,narrative:false};
  const timeout=AbortSignal.timeout(retrievalLimits.retrievalMs);
  const signal=AbortSignal.any([cancellation,timeout]);
  const seen=new Set<string>(), outcomes=new Set<string>();
  let noProgress=0;
  const execute=async(call:ToolCall)=>{
    signal.throwIfAborted();
    const args={...call.args};
    if(args.offset===0)delete args.offset;
    for(const key of ['itemIds','tenderIds'])if(Array.isArray(args[key]))args[key]=[...new Set(args[key] as string[])].sort();
    call={...call,args};
    const key=canonical(call);
    if(seen.has(key)){state.observations.push({call,error:'Identical call blocked; use existing results'});return false;}
    if(state.toolCalls>=retrievalLimits.calls){state.stopReason='tool_call_limit';return false;}
    seen.add(key);state.toolCalls++;
    await onTool?.(call.tool);
    try {
      const result=await tools.execute(call,signal);
      signal.throwIfAborted();
      state.observations.push({call,result});
      const digest=createHash('sha256').update(canonical(result.rows)).digest('hex');
      const fresh=result.rows.length>0&&!outcomes.has(digest);outcomes.add(digest);return fresh;
    }catch(error){
      signal.throwIfAborted();
      state.observations.push({call,error:error instanceof Error?error.message.slice(0,300):'Tool failed'});return false;
    }
  };
  try {
    for(let round=0;round<retrievalLimits.rounds;round++) {
      signal.throwIfAborted();state.rounds++;
      const next=parsePlan(await plan(state,signal));
      state.narrative ||= next.narrative;
      if(next.inventory) {
        tools.inventoryManifest(inventoryFilters(next.inventory));
        if(state.inventory&&canonical(inventoryFilters(state.inventory))!==canonical(inventoryFilters(next.inventory)))throw new Error('Inventory target changed during retrieval');
        state.inventory={...next.inventory,includeRequirements:!!state.inventory?.includeRequirements||next.inventory.includeRequirements};
      }
      let progress=false;
      for(const call of next.calls) {
        if(state.toolCalls>=retrievalLimits.calls){state.stopReason='tool_call_limit';break;}
        progress=await execute(call)||progress;
      }
      if(state.stopReason)break;
      if(next.finish)break;
      noProgress=progress?0:noProgress+1;
      if(noProgress>=retrievalLimits.noProgressRounds){state.stopReason='no_progress';break;}
      if(state.toolCalls>=retrievalLimits.calls){state.stopReason='tool_call_limit';break;}
      if(round===retrievalLimits.rounds-1)state.stopReason='planning_round_limit';
    }
    // Finish canonical inventory pagination without another model call; these reads share the same eight-call budget.
    if(state.inventory) {
      let rows=inventoryRows(tools,state)!;
      while(!rows.coverage.complete&&state.toolCalls<retrievalLimits.calls) {
        const tool=rows.coverage.returnedItems<rows.coverage.totalItems?'getTenderItems':'getItemRequirements';
        const filters=inventoryFilters(state.inventory);
        const pages=state.observations.flatMap(o=>o.result?.tool===tool&&canonical((({offset:_,...rest})=>rest)(o.result.args))===canonical(filters)?[o.result]:[]);
        const previous=pages.at(-1);
        const offset=previous?.coverage.nextOffset??0;
        const call:ToolCall={tool,args:{...filters,...(offset?{offset}:{})}};
        if(seen.has(canonical(call))){state.stopReason??='incomplete_coverage';break;}
        await execute(call);
        rows=inventoryRows(tools,state)!;
      }
      if(!rows.coverage.complete)state.stopReason??=state.toolCalls>=retrievalLimits.calls?'tool_call_limit':'incomplete_coverage';
    }
  }catch(error){
    cancellation.throwIfAborted();
    if(timeout.aborted)state.stopReason='retrieval_deadline';else throw error;
  }
  cancellation.throwIfAborted();
  return state;
}
