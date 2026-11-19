// A real browser against a disposable dev server; no user profile, account, or paid agent call.
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { BrowserPreview, type PreviewCapture } from '../apps/vscode/src/browser-preview.js';
const requests:string[]=[];
const server=createServer((request,response)=>{
  requests.push(request.url??'');
  if(request.url==='/redirect'){response.writeHead(302,{Location:'https://example.com'});response.end();return;}
  response.setHeader('Content-Type','text/html');
  response.end('<!doctype html><title>Preview fixture</title><a id="target" href="/clicked">Checkout <input value="private-input"><textarea>private-textarea</textarea></a><script>console.error("fixture console error");window.fixtureReady=true;</script>');
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const address=server.address();assert.ok(address && typeof address!=='string');
const captures:PreviewCapture[]=[];const states:boolean[]=[];
const preview=new BrowserPreview({headless:true,executable:process.env.JARVIS_CHROME_PATH??'/usr/bin/google-chrome',capture:data=>captures.push(data),changed:open=>states.push(open)});
try{
  const page=await preview.open('http://127.0.0.1:'+address.port+'/?token=hidden-query');
  if (!await page.locator('#jarvis-preview-controls').count()) {
    await page.evaluate(async () => { const key=Object.keys(window).find(key=>key.startsWith('__jarvisPreview_')); if(key)await (window as any)[key]({kind:'errors'}); });
    throw new Error('Inspector did not mount: '+captures.at(-1)?.text);
  }
  await page.getByRole('button',{name:'Jarvis: select element',exact:true}).click();
  await page.locator('#target').click({position:{x:8,y:8}});
  await page.waitForFunction(()=>document.querySelector('#jarvis-preview-controls')!==null);
  assert.equal(captures.length,1);
  assert.match(captures[0]!.text!,/Selector: #target/);
  assert.doesNotMatch(captures[0]!.text!,/private-input|private-textarea|hidden-query/);
  assert.equal(requests.includes('/clicked'),false,'selecting an element does not activate its link');
  await new Promise(resolve=>setTimeout(resolve,800));
  await page.getByRole('button',{name:'Attach errors',exact:true}).click();
  assert.match(captures[1]!.text!,/fixture console error/);
  await new Promise(resolve=>setTimeout(resolve,800));
  await page.getByRole('button',{name:'Attach screenshot',exact:true}).click();
  for(let tries=0;captures.length<3 && tries<50;tries++)await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(captures[2]!.image?.mimeType,'image/png');
  assert.ok(Buffer.from(captures[2]!.image!.base64,'base64').length>100);
  await assert.rejects(page.goto('http://127.0.0.1:'+address.port+'/redirect'));
  assert.ok(!page.url().startsWith('https://example.com'),'redirects cannot navigate to a remote main page');
  await preview.close();assert.equal(states.at(-1),false);
  console.log('PASS real browser preview: selection, sensitive form/query omission, errors, screenshot, navigation guard and cleanup');
}finally{await preview.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
