import {test,expect} from 'vitest';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { elementKey } from '@inkwell/shared/modules/breakdown';
import { buildProjectGraph, graphNeighbors, matchesGraphQuery, filterProjectGraph } from '../../../test/breakdown-graph-fixture.js';

test('QA6d canonical elements have one graph node and backlinks across scripts and scenes',()=>{
 const script=parseFountain('INT. ROOM - DAY\n\nAn umbrella.\n\nEXT. ROAD - DAY\n\nAnother umbrella.\n');
 const scenes=script.blocks.filter((b:any)=>b.type==='scene');
 const manual=Object.fromEntries(scenes.map((b:any,i:number)=>[b.id,[{category:'props',name:i?'  RED   umbrella  ':'Red umbrella'}]]));
 const graph=buildProjectGraph([{id:'a',name:'A',kind:'script',script},{id:'b',name:'B',kind:'script',script}],[],[],{manual:{a:manual,b:manual}});
 const nodes=graph.nodes.filter(n=>n.kind==='element'); expect(nodes).toHaveLength(1);
 expect(graphNeighbors(graph).get(nodes[0].id)?.size).toBe(4);
 expect(matchesGraphQuery(nodes[0],'category:props')).toBe(true);
 const filtered=filterProjectGraph(graph,{show:{element:true,character:true,scene:false,location:true,document:true,note:true,tag:true},query:'',orphans:false,existingOnly:true});
 expect(filtered.nodes.filter(n=>n.kind==='element')).toHaveLength(1);
});
