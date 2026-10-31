import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateContent } from '../tgcloud/lib/ux-contract.js';
const rich = await import('../tgcloud/lib/ux-rich.js').catch(() => ({}));
const fixture = JSON.parse(readFileSync(new URL('./fixtures/ux-rich-wire.json', import.meta.url)));
const text = value => ({ type: 'text', text: value });
const p = value => ({ type: 'paragraph', text: [text(value)] });
const clone = value => structuredClone(value);
function compile(blocks) { assert.equal(typeof rich.compileRich, 'function'); return rich.compileRich(blocks); }
function project(value) { assert.equal(typeof rich.projectReturnedRich, 'function'); return rich.projectReturnedRich(value); }
function choose(content, options) { assert.equal(typeof rich.chooseWireContent, 'function'); return rich.chooseWireContent(content, options); }

test('official fixed input/output fixtures cover genuine table, details, nested ordered/unordered lists and every supported block/mark', () => {
  const result = compile(fixture.blocks);
  assert.deepEqual(result.rich_message, fixture.input);
  assert.equal(result.plain, fixture.plain);
  assert.deepEqual(project(fixture.message.rich_message), result.semantic);
  assert.equal('ordered' in result.rich_message.blocks[3], false);
  assert.equal(result.rich_message.skip_entity_detection, true);
  assert.equal(validateContent({kind:'rich',blocks:fixture.blocks}), true);
});
test('plain expands closed details, labels every table row and retains nested list markers/links', () => {
  const result = compile(fixture.blocks);
  assert.equal(result.plain, fixture.plain);
  assert.deepEqual(choose({kind:'rich',blocks:fixture.blocks},{richSupported:false}),{kind:'plain',text:fixture.plain});
});
test('Unicode scalars and combining marks remain unchanged; no raw HTML/entity guessing', () => {
  const sample = 'я🌿e\u0301 <b>literal</b> @owner #tag https://example.com/';
  const result = compile([p(sample)]);
  assert.equal(result.plain,sample);
  assert.deepEqual(result.rich_message,{blocks:[{type:'paragraph',text:[sample]}],skip_entity_detection:true});
  assert.deepEqual(project({blocks:[{type:'paragraph',text:sample}]}),result.semantic);
  assert.throws(()=>compile([p('\ud800')]),/invalid_rich_content/);
  assert.throws(()=>compile([p('\udfff')]),/invalid_rich_content/);
});
test('canonical AST limits are enforced before compilation, including aggregate rows/items/inlines', () => {
  const valid = [p('🌿'.repeat(16000))];
  assert.equal(compile(valid).plain.length,32000);
  const invalid = [
    [p('x'.repeat(16001))], Array.from({length:101},()=>({type:'divider'})),
    [{type:'table',cells:[Array.from({length:9},()=>[text('x')])]}],
    [{type:'table',cells:Array.from({length:31},()=>[[text('x')]])}],
    [{type:'table',cells:[[[text('x')]],[[text('x')],[text('x')]]]}],
    [{type:'list',ordered:false,items:Array.from({length:34},()=>({blocks:[p('x')]}))}],
    [{type:'table',cells:Array.from({length:30},()=>[[text('a')],[text('b')],[text('c')]])}],
    [{type:'paragraph',text:[{type:'strong',children:[{type:'emphasis',children:[{type:'strong',children:[{type:'emphasis',children:[{type:'strong',children:[text('x')]}]}]}]}]}]}],
    [{type:'paragraph',text:[{type:'link',url:'https://example.com/',children:[{type:'link',url:'https://example.com/',children:[text('x')]}]}]}],
    [{type:'map',location:{}}], [{type:'paragraph',text:[text('x')],html:'<p>x</p>'}]
  ];
  for(const blocks of invalid) assert.throws(()=>compile(blocks),/invalid_rich_content/,JSON.stringify(blocks).slice(0,160));
  assert.equal(compile(Array.from({length:100},()=>({type:'divider'}))).rich_message.blocks.length,100);
  assert.equal(compile([{type:'table',cells:[Array.from({length:8},()=>[text('x')])]}]).rich_message.blocks[0].cells[0].length,8);
  assert.equal(compile([{type:'table',cells:Array.from({length:30},()=>[[text('x')]])}]).rich_message.blocks[0].cells.length,30);
});
test('rich readiness is an explicit boolean, not dynamic SDK Proxy method existence; no API call occurs here', () => {
  let calls=0;
  const api = new Proxy({}, {get:()=>()=>{calls++;}});
  assert.equal(typeof api.sendRichMessage,'function');
  const content={kind:'rich',blocks:[p('x')]}, compiled=compile(content.blocks);
  assert.deepEqual(choose(content,{richSupported:true}),{kind:'rich',rich_message:compiled.rich_message,semantic:compiled.semantic});
  assert.deepEqual(choose(content,{}),{kind:'plain',text:'x'});
  assert.throws(()=>choose(content,{richSupported:api.sendRichMessage}),/invalid_rich_capability/);
  assert.equal(calls,0);
  assert.deepEqual(choose({kind:'plain',text:'x'},{richSupported:true}),{kind:'plain',text:'x'});
  assert.throws(()=>choose({kind:'plain',text:'x',blocks:[]},{}),/invalid_rich_content/);
});
test('plain fallback cap is existing 4000 UTF-16 units and selection rejects oversize before any send', () => {
  for(const value of ['x'.repeat(4001),'🌿'.repeat(2001)]) {
    const content={kind:'rich',blocks:[p(value)]};
    assert.equal(choose(content,{richSupported:true}).kind,'rich');
    assert.throws(()=>choose(content,{richSupported:false}),/rich_fallback_too_long/);
  }
  assert.equal(choose({kind:'rich',blocks:[p('x'.repeat(4000))]},{richSupported:false}).text.length,4000);
});
test('enumerated neutral output defaults and RichText segmentation normalize without discarding semantics', () => {
  const returned=clone(fixture.message.rich_message), expected=compile(fixture.blocks).semantic;
  returned.is_rtl=false;
  Object.assign(returned.blocks[1],{is_bordered:false,is_striped:false,is_compact:false});
  Object.assign(returned.blocks[1].cells[0][0],{colspan:1,rowspan:1,is_header:false});
  returned.blocks[2].is_open=false;
  returned.blocks[0].text=['Сводка ',['🌿']];
  assert.deepEqual(project(returned),expected);
  const marked=[{type:'paragraph',text:[{type:'strong',children:[{type:'emphasis',children:[text('ab')]}]},text('c')]}];
  assert.deepEqual(project({blocks:[{type:'paragraph',text:[{type:'italic',text:{type:'bold',text:['a','b']}},'c']}]}),compile(marked).semantic);
});
test('changed content, table geometry, list order/labels, heading, details or supported marks never compare equal', () => {
  const expected=compile(fixture.blocks).semantic;
  const changes=[
    r=>r.blocks[1].cells[1][1].text='Нет', r=>r.blocks[1].cells[0].pop(),
    r=>r.blocks[1].cells.reverse(), r=>r.blocks[1].cells[0][0].colspan=2,
    r=>r.blocks[1].cells[0][0].align='right',r=>r.blocks[1].cells[0][0].valign='middle',
    r=>r.blocks[2].is_open=true,r=>r.blocks[2].summary='Изменено',
    r=>r.blocks.pop(),r=>r.blocks[0].size=3,r=>r.blocks[3].items.reverse(),
    r=>r.blocks[3].items[0].label='9.',r=>r.blocks[3].items[0].value=9,
    r=>r.blocks[3].items[0].blocks[1].items[0].label='-',
    r=>r.blocks[1].cells[0][1].text={type:'italic',text:'Готово'},
    r=>r.blocks[5].blocks[0].text[2].url='https://other.example/'
  ];
  for(const change of changes) {
    const value=clone(fixture.message.rich_message);change(value);
    let actual;try{actual=project(value);}catch(error){assert.match(error.message,/invalid_returned_rich/);continue;}
    assert.notDeepEqual(actual,expected);
  }
});
test('unexpected output, unknown marks/metadata, media/maps/thinking and input-vs-output class confusion fail closed', () => {
  for(const value of [undefined,{text:fixture.plain},fixture.message,fixture.input,{blocks:[]},
    {blocks:[{type:'paragraph',text:{type:'underline',text:'x'}}]},
    {blocks:[{type:'map',location:{}}]}, {blocks:[{type:'thinking',text:'x'}]},
    {blocks:[{type:'paragraph',text:'x',id:1}]},
    {blocks:[{type:'paragraph',text:'x'}],server_id:1},
    {blocks:[{type:'paragraph',text:'x'}],is_rtl:true},
    {blocks:[{type:'paragraph',text:'\ud800'}]},
    {blocks:Array.from({length:101},()=>({type:'divider'}))},
    {blocks:[{type:'paragraph',text:'x'.repeat(16001)}]}
  ]) assert.throws(()=>project(value),/invalid_returned_rich/);
});

test('unknown non-enumerable AST/output fields reject, and returned discriminator accessors are not evaluated', () => {
  const block=p('x');Object.defineProperty(block,'hidden',{value:'unknown'});
  assert.throws(()=>compile([block]),/invalid_rich_content/);
  const unknown={type:'paragraph',text:'x'};Object.defineProperty(unknown,'hidden',{value:1});
  assert.throws(()=>project({blocks:[unknown]}),/invalid_returned_rich/);
  let reads=0;const accessor={text:'x'};
  Object.defineProperty(accessor,'type',{get(){reads++;throw Error('unsafe getter');}});
  assert.throws(()=>project({blocks:[accessor]}),/invalid_returned_rich/);
  assert.equal(reads,0);
});
