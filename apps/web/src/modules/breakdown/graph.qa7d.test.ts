import { test, expect } from 'vitest';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { buildProjectGraph, filterProjectGraph, matchesGraphQuery } from '../../../test/breakdown-graph-fixture.js';
test('QA7d category filtering and entity focus preserve correct neighbors across scripts',()=>{
 const script=parseFountain('INT. STUDIO - DAY\n\nCrew prepares.');const scene=script.blocks.find((b:any)=>b.type==='scene')!;
 const graph=buildProjectGraph([{id:'a',name:'Feature',kind:'script',script},{id:'b',name:'Second',kind:'script',script}],[],[],{manual:{a:{[scene.id]:[{category:'props',name:'Hero car'},{category:'vehicles',name:'Hero car'}]},b:{[scene.id]:[{category:'props',name:' HERO  CAR '}]}}});
 const elements=graph.nodes.filter(n=>n.kind==='element');expect(elements).toHaveLength(2);
 const prop=elements.find(n=>n.category==='props')!;expect(matchesGraphQuery(prop,'category:props "Hero car" -category:vehicles')).toBe(true);
 const focused=filterProjectGraph(graph,{show:{element:true,character:true,scene:true,location:true,document:true,note:true,tag:true},query:'',orphans:true,existingOnly:true,root:prop.id,depth:1});
 expect(focused.nodes.filter(n=>n.kind==='scene')).toHaveLength(2);expect(focused.nodes.filter(n=>n.kind==='element')).toEqual([prop]);
});
