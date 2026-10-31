import { validateContent, canonicalJson } from './ux-contract.js';

/** Bot API 10.3 block-only mapping. Official-schema fixture/provenance:
 * tests/fixtures/ux-rich-wire.json. No HTML, inferred entities, API or host APIs.
 * Capability readiness is supplied explicitly by the caller before reservation;
 * this pure module never probes, sends, retries or downgrades an attempted send.
 */
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw Error(code); };
const markTypes = { strong: 'bold', emphasis: 'italic', code: 'code', link: 'url' };
const astTypes = { bold: 'strong', italic: 'emphasis', code: 'code', url: 'link' };
function shape(value, required, optional = []) {
  return record(value) && required.every(key => own(value, key)) &&
    Object.getOwnPropertyNames(value).every(key => (required.includes(key) || optional.includes(key)) && own(Object.getOwnPropertyDescriptor(value, key), 'value'));
}
const textNode = text => ({ type: 'text', text });

function wireText(inlines) {
  return inlines.map(inline => inline.type === 'text' ? inline.text : {
    type: markTypes[inline.type], ...(inline.type === 'link' ? { url: inline.url } : {}),
    text: wireText(inline.children),
  });
}
function wireBlocks(blocks) {
  return blocks.map(block => {
    switch (block.type) {
      case 'paragraph': return { type: 'paragraph', text: wireText(block.text) };
      case 'heading': return { type: 'heading', size: block.size, text: wireText(block.text) };
      case 'pre': return { ...block };
      case 'divider': return { type: 'divider' };
      case 'quote': return { type: 'blockquote', blocks: wireBlocks(block.blocks) };
      case 'details': return { type: 'details', summary: wireText(block.summary), blocks: wireBlocks(block.blocks), ...(block.is_open ? { is_open: true } : {}) };
      case 'list': return { type: 'list', items: block.items.map((item, i) => ({ ...(block.ordered ? { type: '1', value: i + 1 } : {}), blocks: wireBlocks(item.blocks) })) };
      case 'table': return { type: 'table', cells: block.cells.map(row => row.map(cell => ({ text: wireText(cell), align: 'left', valign: 'top' }))) };
    }
  });
}

/** Canonical inline semantics are text runs with active marks, not arbitrary
 * string/array segmentation or equivalent order of nested bold/italic marks.
 * URL targets and code/strong/emphasis marks are never discarded.
 */
function semanticText(inlines) {
  const runs = [];
  const visit = (values, marks) => {
    for (const value of values) {
      if (value.type !== 'text') {
        const mark = { type: value.type, ...(value.type === 'link' ? { url: value.url } : {}) };
        const next = [...marks, mark].sort((a, b) => canonicalJson(a) < canonicalJson(b) ? -1 : canonicalJson(a) > canonicalJson(b) ? 1 : 0);
        visit(value.children, next.filter((mark, i) => i === 0 || canonicalJson(mark) !== canonicalJson(next[i - 1])));
      } else if (value.text !== '') {
        const last = runs[runs.length - 1];
        if (last && canonicalJson(last.marks) === canonicalJson(marks)) last.text += value.text;
        else runs.push({ text: value.text, marks });
      }
    }
  };
  visit(inlines, []);
  return runs;
}
function semantics(blocks) {
  return blocks.map(block => {
    switch (block.type) {
      case 'paragraph': return { type: 'paragraph', text: semanticText(block.text) };
      case 'heading': return { type: 'heading', size: block.size, text: semanticText(block.text) };
      case 'pre': return { type: 'pre', text: block.text, ...(own(block, 'language') ? { language: block.language } : {}) };
      case 'divider': return { type: 'divider' };
      case 'quote': return { type: 'quote', blocks: semantics(block.blocks) };
      case 'details': return { type: 'details', summary: semanticText(block.summary), blocks: semantics(block.blocks), is_open: block.is_open };
      case 'table': return { type: 'table', cells: block.cells.map(row => row.map(semanticText)) };
      case 'list': return { type: 'list', ordered: block.ordered, items: block.items.map((item, i) => ({ label: block.ordered ? (i + 1) + '.' : '•', blocks: semantics(item.blocks) })) };
    }
  });
}
const plainText = inlines => inlines.map(value => value.type === 'text' ? value.text : value.type === 'link' ? plainText(value.children) + ' (' + value.url + ')' : plainText(value.children)).join('');
function plainBlocks(blocks, nested = false) {
  return blocks.map(block => {
    switch (block.type) {
      case 'paragraph': case 'heading': return plainText(block.text);
      case 'pre': return block.text;
      case 'divider': return '—';
      case 'quote': return plainBlocks(block.blocks, true).split('\n').map(line => '> ' + line).join('\n');
      case 'details': return plainText(block.summary) + '\n' + plainBlocks(block.blocks, true);
      case 'table': return block.cells.map((row, i) => 'Строка ' + (i + 1) + ': ' + row.map(plainText).join(' | ')).join('\n');
      case 'list': return block.items.map((item, i) => {
        const lines = plainBlocks(item.blocks, true).split('\n');
        return (block.ordered ? (i + 1) + '.' : '•') + ' ' + lines[0] + lines.slice(1).map(line => '\n  ' + line).join('');
      }).join('\n');
    }
  }).join(nested ? '\n' : '\n\n');
}

/** Decode ONLY the reviewed subset of official RichBlock/RichText classes.
 * Neutral fields are enumerated and constrained below, never blanket-ignored:
 * false is_rtl/table styles/header, unit spans, fixed left/top alignment,
 * omitted/false closed-details flag, empty/absent pre language.
 * Changed defaults, labels, checkboxes, captions and unknown fields reject.
 */
function decode(rich, input = false) {
  const bad = () => fail('invalid_returned_rich');
  // Reject accessors, cycles, symbols, non-JSON data and malformed surrogates.
  try { canonicalJson(rich); } catch { bad(); }
  if (!shape(rich, ['blocks'], input ? ['skip_entity_detection'] : ['is_rtl']) ||
      (input ? rich.skip_entity_detection !== true : own(rich, 'is_rtl') && rich.is_rtl !== false)) bad();
  let nodes = 0;
  const node = depth => { if (++nodes > 100 || depth > 6) bad(); };
  const array = value => { if (!Array.isArray(value) || !value.length) bad(); return value; };
  function inline(value, depth, arrays = 0) {
    if (Array.isArray(value)) {
      if (arrays >= 6) bad();
      return array(value).flatMap(child => inline(child, depth, arrays + 1));
    }
    node(depth);
    if (typeof value === 'string') return [textNode(value)];
    if (!shape(value, ['type', 'text'], ['url']) || !own(astTypes, value.type) ||
        (value.type === 'url' ? !own(value, 'url') : own(value, 'url'))) bad();
    return [{ type: astTypes[value.type], ...(value.type === 'url' ? { url: value.url } : {}), children: inline(value.text, depth + 1) }];
  }
  function blocks(values, depth) {
    return array(values).map(block => {
      node(depth);
      if (!record(block) || !own(Object.getOwnPropertyDescriptor(block, 'type') ?? {}, 'value')) bad();
      const expect = (required, optional) => { if (!shape(block, required, optional)) bad(); };
      switch (block.type) {
        case 'paragraph': case 'heading': {
          expect(block.type === 'heading' ? ['type', 'text', 'size'] : ['type', 'text']);
          return { type: block.type, text: inline(block.text, depth + 1), ...(block.type === 'heading' ? { size: block.size } : {}) };
        }
        case 'pre': {
          expect(['type', 'text'], ['language']);
          if (typeof block.text !== 'string') bad();
          return { type: 'pre', text: block.text, ...(own(block, 'language') && block.language !== '' ? { language: block.language } : {}) };
        }
        case 'divider': expect(['type']); return { type: 'divider' };
        case 'blockquote': expect(['type', 'blocks']); return { type: 'quote', blocks: blocks(block.blocks, depth + 1) };
        case 'details': {
          expect(['type', 'summary', 'blocks'], ['is_open']);
          if (own(block, 'is_open') && typeof block.is_open !== 'boolean') bad();
          return { type: 'details', summary: inline(block.summary, depth + 1), blocks: blocks(block.blocks, depth + 1), is_open: block.is_open === true };
        }
        case 'list': {
          expect(['type', 'items']);
          let ordered;
          const items = array(block.items).map((item, i) => {
            node(depth);
            if (!shape(item, input ? ['blocks'] : ['blocks', 'label'], ['type', 'value'])) bad();
            const numbered = own(item, 'type') || own(item, 'value');
            if (i === 0) ordered = numbered;
            if (numbered !== ordered || (numbered && (item.type !== '1' || item.value !== i + 1)) ||
                (!input && item.label !== (numbered ? (i + 1) + '.' : '•'))) bad();
            return { blocks: blocks(item.blocks, depth + 1) };
          });
          return { type: 'list', ordered, items };
        }
        case 'table': {
          expect(['type', 'cells'], ['is_bordered', 'is_striped', 'is_compact']);
          for (const field of ['is_bordered', 'is_striped', 'is_compact']) if (own(block, field) && block[field] !== false) bad();
          const cells = array(block.cells).map(row => {
            node(depth);
            return array(row).map(cell => {
              if (!shape(cell, ['align', 'valign'], ['text', 'colspan', 'rowspan', 'is_header']) || cell.align !== 'left' || cell.valign !== 'top' ||
                  (own(cell, 'colspan') && cell.colspan !== 1) || (own(cell, 'rowspan') && cell.rowspan !== 1) || (own(cell, 'is_header') && cell.is_header !== false)) bad();
              return inline(own(cell, 'text') ? cell.text : '', depth + 1);
            });
          });
          return { type: 'table', cells };
        }
        default: bad();
      }
    });
  }
  const result = blocks(rich.blocks, 1);
  if (!validateContent({ kind: 'rich', blocks: result })) bad();
  return result;
}

export function compileRich(blocks) {
  let clean;
  try { clean = JSON.parse(canonicalJson(blocks)); } catch { fail('invalid_rich_content'); }
  if (!validateContent({ kind: 'rich', blocks }) || !validateContent({ kind: 'rich', blocks: clean })) fail('invalid_rich_content');
  const rich_message = { blocks: wireBlocks(clean), skip_entity_detection: true };
  // Check the compiled wire representation against the SAME frozen AST budget.
  decode(rich_message, true);
  return { rich_message, plain: plainBlocks(clean), semantic: semantics(clean) };
}
export function projectReturnedRich(rich_message) {
  return semantics(decode(rich_message));
}
export function chooseWireContent(content, { richSupported = false } = {}) {
  if (typeof richSupported !== 'boolean') fail('invalid_rich_capability');
  try { canonicalJson(content); } catch { fail('invalid_rich_content'); }
  if (!validateContent(content)) fail('invalid_rich_content');
  if (content.kind === 'plain') return { kind: 'plain', text: content.text };
  const compiled = compileRich(content.blocks);
  if (richSupported) return { kind: 'rich', rich_message: compiled.rich_message, semantic: compiled.semantic };
  if (compiled.plain.length > 4000) fail('rich_fallback_too_long');
  if (!validateContent({ kind: 'plain', text: compiled.plain })) fail('invalid_rich_fallback');
  return { kind: 'plain', text: compiled.plain };
}

/** Shared idempotent projection runs before hashing, never after reservation. */
export function projectQuestionContent(content) {
  if (!validateContent(content)) fail('invalid_rich_content');
  const guidance = 'Buttons are optional. You can reply to this message in your own words.';
  const suffix = '\n\n' + guidance;
  const paragraph = { type: 'paragraph', text: [{ type: 'text', text: guidance }] };
  const projected = content.kind === 'plain'
    ? {kind:'plain',text:content.text.endsWith(suffix)?content.text:content.text+suffix}
    : {kind:'rich',blocks:canonicalJson(content.blocks.at(-1))===canonicalJson(paragraph)?content.blocks:[...content.blocks,paragraph]};
  if (!validateContent(projected)) fail('rich_fallback_too_long');
  // Every question has a durable display context, even when rich wire is used.
  chooseWireContent(projected,{richSupported:false});
  return projected;
}
