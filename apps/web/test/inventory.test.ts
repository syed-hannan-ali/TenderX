import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attributeLabel, matchesInventory, parseInventory, requirementValue } from '../src/lib/inventory.ts';
import { findSavedAnswer, getConversation } from '../src/lib/api.ts';
const requirement = { id: 'r', attribute: 'operating_system', operator: 'contains', value: 'Windows 11 Pro', unit: null, requirementType: 'required', evidence: 'Original Windows 11 Pro', sourceNumber: 1 };
const item = { id: 'i', itemNumber: '01', itemName: 'Laptop', quantity: 10, manufacturer: null, lotNumber: '1', requirementType: 'required', totalRequirements: 1, sourceNumber: 1, requirements: [requirement] };
const inventory = { title: 'ITOPS-18', preamble: 'Inventory', footer: '', markdownLength: 20, requirementsRequested: true, items: [item] };

test('specification labels are readable and formatting preserves original units and values', () => {
  assert.equal(attributeLabel('operating_system'), 'Operating system');
  assert.equal(attributeLabel('ram'), 'RAM');assert.equal(attributeLabel('gpu_cores'), 'GPU cores');assert.equal(attributeLabel('ipad_case'), 'iPad case');
  assert.equal(requirementValue(requirement), 'Windows 11 Pro');
  assert.equal(requirementValue({ ...requirement, operator: '>=', value: 1.2, unit: 'metres' }), 'At least 1.2 metres');
  assert.equal(requirementValue({ ...requirement, operator: '<=', value: 120, unit: 'Hz' }), 'At most 120 Hz');
  assert.equal(requirementValue({ ...requirement, operator: null, value: null }), 'Unspecified');
});

test('inventory search matches labels and evidence without dropping a matching item’s other requirements', () => {
  assert.ok(matchesInventory(item, 'Operating system'));assert.ok(matchesInventory(item, 'original windows'));assert.ok(matchesInventory(item, 'laptop'));
  assert.equal(matchesInventory(item, 'printer'), false);assert.ok(matchesInventory(item, ''));
  assert.equal(parseInventory(inventory).items[0].requirements.length, 1);
  assert.throws(() => parseInventory({ ...inventory, items: [item, item] }), /Invalid inventory item/);
  assert.throws(() => parseInventory({ ...inventory, items: [{ ...item, requirements: [{ ...requirement, sourceNumber: -1 }] }] }), /Invalid item requirement/);
});

test('retry recovery finds the saved completed turn and refuses to duplicate advanced conversations', async t => {
  const question = { messageId: 'q', sequenceNumber: 3, role: 'user' as const, content: 'Question', citations: [] };
  const answer = { messageId: 'a', sequenceNumber: 4, role: 'assistant' as const, content: 'Saved answer', citations: [] };
  assert.equal(findSavedAnswer([question, answer], 2, 'Question'), answer);
  assert.equal(findSavedAnswer([], 2, 'Question'), null);
  assert.throws(() => findSavedAnswer([question, answer], 2, 'Different question'), /advanced/);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls++;assert.equal(url, '/api/conversations/thread');assert.equal(options.method, undefined);
    return Response.json({ conversationId: 'thread', messages: [question, answer] });
  });
  const saved = await getConversation('thread', new AbortController().signal);
  assert.equal(findSavedAnswer(saved, 2, 'Question')?.content, 'Saved answer');assert.equal(calls, 1);
});
