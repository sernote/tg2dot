/** Discovery schemas mirror the frozen bridge AST; validators/compiler also
 * enforce aggregate nodes, Unicode scalars, depth and rectangular tables. */
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const ref=name=>({$ref:'#/$defs/'+name});
const array=(items,minItems=1,maxItems=100)=>({type:'array',items,minItems,maxItems});
const tagged=(type,properties,required)=>object({type:{const:type},...properties},required?['type',...required]:undefined);
const leaf=tagged('text',{text:{type:'string',maxLength:16000}});
const inline=noLink=>({oneOf:[leaf,tagged('strong',{children:array(ref(noLink?'InlineNoLink':'Inline'))}),tagged('emphasis',{children:array(ref(noLink?'InlineNoLink':'Inline'))}),tagged('code',{children:array(ref('TextLeaf'))}),...(!noLink?[tagged('link',{url:{type:'string',minLength:1,maxLength:2048,pattern:'^[Hh][Tt][Tt][Pp][Ss]://[^\\s/@]+(?:[/?#]|$)',description:'HTTPS only, no credentials or control characters.'},children:array(ref('InlineNoLink'))})]:[])]});
const inlines=()=>array(ref('Inline'));
const blocks=()=>array(ref('Block'));
export const uxSchemaDefs={
 TextLeaf:leaf,Inline:inline(false),InlineNoLink:inline(true),
 Block:{oneOf:[
  tagged('paragraph',{text:inlines()}),tagged('heading',{text:inlines(),size:{type:'integer',minimum:1,maximum:6}}),
  tagged('list',{ordered:{type:'boolean'},items:array(object({blocks:blocks()}))}),
  tagged('pre',{text:{type:'string',maxLength:16000},language:{type:'string',pattern:'^[A-Za-z0-9_+-]{1,32}$'}},['text']),
  tagged('quote',{blocks:blocks()}),tagged('divider',{}),
  tagged('table',{cells:array(array(inlines(),1,8),1,30)}),
  tagged('details',{summary:inlines(),blocks:blocks(),is_open:{type:'boolean'}}),
 ]},
};
export const contentSchema={description:'Exact Content AST, not HTML/parse_mode or caller fallback. Rich: at most 16000 Unicode scalars of aggregate text, 100 aggregate nodes (including list items/table rows), depth 6, tables rectangular with 8 columns/30 rows. Compiler owns fallback; fallback must fit 4000 UTF-16 units before send.',oneOf:[object({kind:{const:'plain'},text:{type:'string',minLength:1,maxLength:4000}}),object({kind:{const:'rich'},blocks:blocks()})]};
export const questionSchema=object({question_key:{type:'string',pattern:'^[A-Za-z0-9_-]{1,80}$',description:'Immutable request-bound opaque key.'},options:array(object({option_id:{type:'string',pattern:'^[A-Za-z0-9_-]{1,80}$'},label:{type:'string',minLength:1,maxLength:80}}),1,8),expires_in_seconds:{type:'integer',minimum:1,maximum:86400,description:'Normally 86400 unless a shorter expiry is requested. One selection; unique option IDs, duplicate labels allowed.'}});
