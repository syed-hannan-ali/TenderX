import type { ChatCitation } from './chat.repository';
import { ChatTools } from './chat.tools';
import { inventoryRows, type RetrievalState } from './retrieval-agent';

export const markdownValue = (value: unknown) => String(value??'Unspecified')
  .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\\/g,'\\\\')
  .replace(/([`*_{}|])/g,'\\$1').replace(/\[/g,'&#91;').replace(/\]/g,'&#93;').replace(/[\r\n]+/g,' ');

export function inventoryAnswer(tools: ChatTools, state: RetrievalState) {
  const data=inventoryRows(tools,state);
  if(!data||!state.inventory)return null;
  const citations:ChatCitation[]=[];const labels=new Map<string,number>();
  let uncitedItems=0,uncitedRequirements=0;
  const cite=(pageId:unknown)=>{
    if(typeof pageId!=='string')return '';
    const existing=labels.get(pageId);if(existing)return `[${existing}]`;
    const source=tools.source(pageId);if(!source)return '';
    const number=citations.length+1;citations.push({...source,number});labels.set(pageId,number);return `[${number}]`;
  };
  const details=state.observations.flatMap(o=>o.result?.tool==='getTenderDetails'?o.result.rows:[]).find(r=>r.id===state.inventory!.tenderId);
  const title=details?.referenceNumber??tools.catalogue().find(t=>t.id===state.inventory!.tenderId)?.referenceNumber??state.inventory.tenderId;
  const c=data.coverage;
  const parts=[`## ${markdownValue(title)} — ${c.complete?'Stored procurement inventory':'Partial procurement inventory'}\n\n`,
    `Coverage: **${c.returnedItems}/${c.totalItems} items**${c.requirementsRequested?`, **${c.returnedRequirements}/${c.totalRequirements} requirements**`:''}.\n\n`,
    'Values and quotations below are unreviewed extractions. Verify the linked PDF pages before bidding.\n\n'];
  if(state.stopReason)parts.push(`Retrieval stopped: **${state.stopReason.replaceAll('_',' ')}**. ${c.complete?'The requested stored inventory is complete; other requested topics may need another question.':'This response is incomplete; request the remaining records.'}\n\n`);
  const byItem=new Map<string,Record<string,unknown>[]>();
  for(const row of data.requirements){const key=String(row.itemId);const list=byItem.get(key)??[];list.push(row);byItem.set(key,list);}
  for(const[index,item]of data.items.entries()) {
    const source=cite(item.pageId);if(!source)uncitedItems++;
    parts.push(`### Item ${markdownValue(item.itemNumber??index+1)} — ${markdownValue(item.itemName)}\n\n`,
      `Quantity: **${markdownValue(item.quantity)}**${item.manufacturer!=null?` · Manufacturer: ${markdownValue(item.manufacturer)}`:''}${item.lotNumber!=null?` · Lot ${markdownValue(item.lotNumber)}`:''}${item.requirementType!=null?` · Classification: ${markdownValue(item.requirementType)}`:''}. ${source||'(Source page unresolved)'}\n\n`);
    if(c.requirementsRequested) {
      const requirements=byItem.get(String(item.id))??[];
      if(!Number(item.totalRequirements))parts.push('No item-specific requirements are stored.\n\n');
      else if(requirements.length<Number(item.totalRequirements))parts.push(`**Partial requirements: ${requirements.length}/${item.totalRequirements}.**\n\n`);
      for(const requirement of requirements){
        const reference=cite(requirement.pageId);if(!reference)uncitedRequirements++;
        parts.push(`- **${markdownValue(requirement.attribute)}:** ${markdownValue(requirement.operator)} ${markdownValue(requirement.value)}${requirement.unit!=null?` ${markdownValue(requirement.unit)}`:''}${requirement.requirementType!=null?` (${markdownValue(requirement.requirementType)})`:''}`
          +`${requirement.evidence!=null?` — “${markdownValue(requirement.evidence)}”`:''}. ${reference||'(Source page unresolved)'}\n`);
      }
      parts.push('\n');
    }
  }
  if(uncitedItems||uncitedRequirements)parts.push(`Source links unresolved: ${uncitedItems} items, ${uncitedRequirements} requirements.\n`);
  if(parts.join('').length>300_000)throw new Error('Inventory exceeds the response limit; narrow the requested items');
  return {parts,citations,coverage:{...c,uncitedItems,uncitedRequirements},renderedItemIds:data.items.map(r=>String(r.id)),
    renderedRequirementIds:c.requirementsRequested?data.requirements.map(r=>String(r.id)):[]};
}
