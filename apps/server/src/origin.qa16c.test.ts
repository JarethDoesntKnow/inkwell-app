import {test,expect,vi} from 'vitest';
vi.mock('./config.js',()=>({config:{publicUrl:'https://inkwell.example.test:9443/path'}}));
import {foreignRequest,appOrigin} from './origin.js';
test('QA16c PUBLIC_URL controls HTTP and websocket origin independently of request host',()=>{
 const request='http://localhost:8833/collab';expect(appOrigin(request)).toBe('https://inkwell.example.test:9443');
 expect(foreignRequest('https://inkwell.example.test:9443','same-origin',request)).toBe(false);
 for(const origin of ['http://localhost:8833','https://inkwell.example.test','https://inkwell.example.test:9444','http://inkwell.example.test:9443','null','https://inkwell.example.test:9443/','https://inkwell.example.test:9443.evil'])expect(foreignRequest(origin,undefined,request),origin).toBe(true);
 expect(foreignRequest(undefined,undefined,request)).toBe(false);expect(foreignRequest('https://inkwell.example.test:9443','cross-site',request)).toBe(true);
});
