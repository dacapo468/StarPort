'use strict';

// Serialized by chrome.scripting into the paired main document only.
function pageOperation(url,op,args){
  const error=code=>({error:code});
  if(location.href!==url||window!==top||document.prerendering)return error('web_changed');
  const key='__starportBoundPage';
  if(op==='reset'){delete globalThis[key];return {};}
  if(op==='dimensions')return {w:innerWidth,h:innerHeight,scale:visualViewport?.scale??1};
  if(op==='visibility')return {hidden:document.hidden,...document.fullscreenElement?{pageFullscreen:true}:{}};
  const view=()=>[innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio,visualViewport?.scale,
    visualViewport?.offsetLeft,visualViewport?.offsetTop].join('/');
  const parent=n=>n.assignedSlot||n.parentElement||n.getRootNode().host;
  function ancestor(n,predicate){
    for(let i=0;n&&i<160;i++,n=parent(n))if(predicate(n))return true;
    return !!n; // Refuse a path beyond the traversal budget.
  }
  const protectedNode=n=>n.matches('iframe,frame,object,embed,[inert],[aria-disabled="true"],input[type="file"],input[type="password"]');
  function below(root,n){
    for(let i=0;n&&i<160;i++,n=parent(n))if(n===root)return true;
    return false;
  }
  const is=(node,tag)=>node?.namespaceURI==='http://www.w3.org/1999/xhtml'&&node.localName===tag;
  // The operator can separately include visible same-origin HTML frames.
  // Keep all references in the top isolated world. A descendant never receives
  // a script, an authorization token or access to another origin's contents.
  const frames=op==='inspect'?new Map():globalThis[key]?.frames;
  const rootBounds={left:0,top:0,right:innerWidth,bottom:innerHeight};
  function frameInfo(frame){
    try{
      const host=frame.ownerDocument,outer=frames?.get(host);
      if(!is(frame,'iframe')||!frame.isConnected||host!==document&&!outer||
          frame.matches('[sandbox],[srcdoc],[credentialless],[inert]')||!frame.getAttribute('src')||
          ancestor(frame,n=>{
            const css=host.defaultView.getComputedStyle(n);
            return n!==frame&&protectedNode(n)||n.matches('[aria-hidden="true"],[aria-disabled="true"]')||
              css.visibility!=='visible'||Number(css.opacity)===0||css.transform!=='none'||
              css.translate!=='none'||css.scale!=='none'||css.rotate!=='none'||Number(css.zoom)!==1||
              (n===frame||n.shadowRoot||n.matches('[aria-label],[aria-labelledby]'))&&marked(n);
          }))return;
      // A frame on the same origin at the end of a cross-origin chain is
      // not sufficient. Its parent document must already be authorized.
      const doc=frame.contentDocument,w=doc?.defaultView;
      if(!w||w.frameElement!==frame||!doc.documentElement||doc.prerendering||
          doc.contentType!=='text/html'||doc.readyState==='loading'||w.visualViewport?.scale!==1)return;
      const src=new URL(frame.src),dest=new URL(w.location.href);
      if(![src,dest].every(u=>u.origin===location.origin&&/^https?:$/.test(u.protocol)&&!u.username&&!u.password))return;
      const r=frame.getBoundingClientRect(),css=host.defaultView.getComputedStyle(frame);
      if(['paddingLeft','paddingTop','paddingRight','paddingBottom'].some(k=>parseFloat(css[k])!==0)||
          Math.abs(r.width-frame.offsetWidth)>.51||Math.abs(r.height-frame.offsetHeight)>.51||
          w.innerWidth!==frame.clientWidth||w.innerHeight!==frame.clientHeight)return;
      const x=(outer?.x??0)+r.left+frame.clientLeft,y=(outer?.y??0)+r.top+frame.clientTop;
      const clip=outer?.clip??rootBounds;
      const left=Math.max(x,clip.left),top=Math.max(y,clip.top);
      const right=Math.min(x+w.innerWidth,clip.right),bottom=Math.min(y+w.innerHeight,clip.bottom);
      if(!Number.isFinite(x+y)||right-left<4||bottom-top<4)return;
      return {doc,frame,outer,depth:(outer?.depth??0)+1,x,y,w:w.innerWidth,h:w.innerHeight,
        clip:{left,top,right,bottom},url:dest.href,src:src.href};
    }catch{return;}
  }
  function sameFrame(a,b){
    return a&&b&&['doc','frame','x','y','w','h','url','src'].every(k=>a[k]===b[k])&&attached(a);
  }
  function current(info){
    // One synchronous observation collects and uses the same document tree.
    if(op==='inspect')return true;
    for(let v=info;v;v=v.outer){
      const fresh=frameInfo(v.frame);
      if(!sameFrame(v,fresh)||v.outer!==fresh.outer)return false;
    }
    return true;
  }
  function front(doc,x,y){
    let n=doc.elementFromPoint(x,y);
    for(let i=0;i<12&&n?.shadowRoot;i++){
      const next=n.shadowRoot.elementFromPoint(x,y);
      if(!next||next===n)break;
      n=next;
    }
    return n;
  }
  function at(x,y,doc=document){
    const info=frames?.get(doc);
    if(doc!==document){
      if(!info||!current(info))return;
      // Hit-test in the viewport of each containing document. A floating
      // panel at any level may now be covering the authorized editor.
      for(let v=info;v;v=v.outer){
        const {left,top,right,bottom}=v.clip;
        if(x<=left||y<=top||x>=right-1||y>=bottom-1||
           front(v.frame.ownerDocument,x-(v.outer?.x??0),y-(v.outer?.y??0))!==v.frame)return;
      }
    }
    const n=front(doc,x-(info?.x??0),y-(info?.y??0));
    return n&&!ancestor(n,protectedNode)?n:null;
  }
  function active(doc=document){
    function local(d){
      let n=d.activeElement;
      for(let i=0;i<12&&n?.shadowRoot?.activeElement;i++)n=n.shadowRoot.activeElement;
      return n;
    }
    if(doc!==document){
      const info=frames?.get(doc);
      if(!info||!current(info))return;
      for(let v=info;v;v=v.outer)if(local(v.frame.ownerDocument)!==v.frame)return;
    }
    return local(doc);
  }
  const formatted=new Set(['number','date','time','month','week','datetime-local']);
  function inputFormat(n,type){
    if(!formatted.has(type))return;
    const format={type};
    for(const field of ['min','max','step']){
      const rule=n.getAttribute(field);
      if(!rule)continue;
      if(!/^[0-9+.:TWeE-]{1,48}$/.test(rule)&&!(field==='step'&&rule==='any'))return;
      format[field]=rule;
    }
    return format;
  }
  const sensitive=/pass(?:word|code)?|token|secret|(?:^|[^a-z])(otp|pin|cvv|cvc)(?:$|[^a-z])|card.?number|cc-|one.time.code|verification.?code|security.?code|api.?key|pin.?code|webauthn|密码|密钥|口令|验证码|动态码|安全码|校验码|助记词|银行卡/i;
  function marked(n){
    const named=linkedName(n);
    if(named.blocked)return true;
    const raw=[named.name,n.localName,n.getAttribute('aria-label'),n.id,n.getAttribute('name'),n.title,
      n.getAttribute('autocomplete'),n.getAttribute('placeholder'),n.getAttribute('type'),
      n.getAttribute('aria-placeholder'),n.getAttribute('aria-description')].join(' ');
    const plain=raw.length>2048?'':raw.normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu,'');
    return !plain||sensitive.test(plain)||sensitive.test(plain.replace(/\s+/g,''));
  }
  function confidential(n){
    if(marked(n)||sensitive.test(label(n,'Edit')))return true;
    if(!n.matches('textarea,input,select,[contenteditable]'))return false;
    // A component can put all sensitive metadata on a host or slot,
    // leaving its inner control as an ordinary unnamed text field.
    if(n.labels?.length>8||Array.from(n.labels||[]).some(l=>marked(l)||sensitive.test(caption(l))))return true;
    return ancestor(parent(n),v=>(v.shadowRoot||is(v,'slot')||v.localName.includes('-')||
      v.matches('[role="textbox"],[role="searchbox"],[aria-label],[aria-labelledby]'))&&marked(v));
  }
  // A code view or an IME composition area often exposes only the cursor
  // neighborhood. Never treat that string as the complete editable document.
  function partialEditor(n){
    return ancestor(n,v=>v.matches('.cm-content,.cm-editor,.CodeMirror,.CodeMirror-code,.monaco-editor,.inputarea,'+
      '.native-edit-context,.ace_editor,.ace_text-input,.xterm,.xterm-helper-textarea'));
  }
  function editType(n,host){
    if(!n?.isConnected||n.ownerDocument!==document&&!frames?.has(n.ownerDocument)||n.matches(':disabled')||n.readOnly||
      ancestor(n,a=>protectedNode(a)||a.matches('[aria-readonly="true"]'))||
      /(password|one-time-code|cc-|webauthn)/i.test(n.getAttribute('autocomplete')||''))return;
    if(partialEditor(n)||confidential(n)||ancestor(n,v=>v.matches('[aria-hidden="true"]')))return;
    const mask=n.ownerDocument.defaultView.getComputedStyle(n).webkitTextSecurity;
    if(mask&&mask!=='none')return;
    // Mixed documents may contain links, widgets or images. A visible,
    // literal paragraph can be addressed independently without flattening
    // its siblings. The host, paragraph and text run must survive focus.
    if(host){
      if(n.parentElement===host&&editType(host)==='plain'&&is(n,'p')&&textElement(n,true)&&
        n.childNodes.length===1&&n.firstChild.nodeType===Node.TEXT_NODE&&n.firstChild.data.trim()&&
        n.innerText===n.firstChild.data&&n.firstChild.length<=1800)return 'plain';
      return;
    }
    if(is(n,'input')&&formatted.has(n.type)){
      if(n.validity.badInput||!inputFormat(n,n.type))return;
      return n.type;
    }
    if(is(n,'textarea'))return 'textarea';
    if(is(n,'input')&&['text','search','url','tel'].includes(n.type))return n.type;
    if(n.isContentEditable&&n.hasAttribute('contenteditable')&&!parent(n)?.isContentEditable){
      return 'plain';
    }
  }
  function read(n,type){
    if(type!=='plain')return n.value;
    const placeholder=e=>e.childNodes.length===1&&e.firstChild.nodeName==='BR';
    if(placeholder(n)||n.childNodes.length===1&&['P','DIV'].includes(n.firstChild.nodeName)&&placeholder(n.firstChild))return '';
    return n.innerText.replace(/\r\n?/g,'\n');
  }
  // Limit extended text editing to literal paragraph content. Map offsets to
  // the original text nodes; no HTML insertion, editor API or main-world JS.
  const inlineMarks=new Map([['SPAN',0],['STRONG',1],['B',1],['EM',2],['I',2],['U',4],['S',8]]);
  function textElement(e,extended){
    const tag=e.tagName;
    if(!e.isContentEditable||e.shadowRoot||!is(e,e.localName))return false;
    if(!e.attributes.length&&['BR','P','DIV'].includes(tag))return true;
    if(!extended)return false;
    if(inlineMarks.has(tag))return !e.attributes.length||
      e.attributes.length===1&&e.getAttribute('data-lexical-text')==='true';
    if(e.attributes.length!==1)return false;
    if(tag==='BR')return e.getAttribute('class')==='ProseMirror-trailingBreak'||
      e.getAttribute('data-lexical-managed-linebreak')==='true';
    return tag==='P'&&['auto','ltr','rtl'].includes(e.getAttribute('dir'));
  }
  function plainFlow(n,paging=false,extended=false){
    if(n.shadowRoot||n.getRootNode()!==n.ownerDocument||partialEditor(n))return;
    const doc=n.ownerDocument,win=doc.defaultView;
    const tree=doc.createTreeWalker(n,NodeFilter.SHOW_ALL);
    const nodes=[],runs=[],attrs=[],marks=new Map();
    let offset=0,styled=false,wrapped=false;
    const value=read(n,'plain');
    const limit=paging?65536:1800;
    if(value.length>limit)return;
    for(let e=n;e;e=tree.nextNode()){
      if(nodes.length>=(paging?2049:257))return;
      nodes.push(e);
      if(e.nodeType===Node.ELEMENT_NODE){
        if(e!==n){
          if(!textElement(e,extended))return;
          const parent=e.parentElement;
          if(inlineMarks.has(e.tagName)||e.attributes.length)wrapped=true;
          if(inlineMarks.get(e.tagName))styled=true;
          marks.set(e,(marks.get(parent)||0)|(inlineMarks.get(e.tagName)||0));
          attrs.push(e.attributes.length?e.attributes[0].name+'='+e.attributes[0].value:'');
        }
        const style=win.getComputedStyle(e);
        for(const pseudo of ['::before','::after']){
          if(!['none','normal'].includes(win.getComputedStyle(e,pseudo).content))return;
        }
        if(style.display==='none'||style.visibility!=='visible'||style.contentVisibility==='hidden'||style.opacity==='0'||
          style.webkitTextSecurity&&style.webkitTextSecurity!=='none'||style.textTransform!=='none')return;
      }else if(e.nodeType===Node.TEXT_NODE){
        if(!e.data.length)continue;
        if(e.data.length>limit)return;
        // innerText includes visual breaks at block boundaries. Never
        // assign those separators to an arbitrary neighboring DOM node.
        while(!value.startsWith(e.data,offset)&&value[offset]==='\n')offset++;
        if(!value.startsWith(e.data,offset))return;
        runs.push({node:e,start:offset,end:offset+e.data.length,marks:marks.get(e.parentElement)||0});
        offset+=e.data.length;
      }else return;
    }
    if(/[^\n]/.test(value.slice(offset)))return;
    // Do not widen acceptance of an arbitrary mixed editable region. Only
    // accept direct paragraphs and their literal inline children.
    if(wrapped&&nodes.slice(1).some(e=>e.parentNode===n?!is(e,'p'):
       e.nodeType===Node.ELEMENT_NODE&&!inlineMarks.has(e.tagName)&&!is(e,'br')))return;
    if(styled&&(!value||!runs.length))return;
    return {nodes,runs,attrs,styled,extended};
  }
  function sameFlow(before,now){
    return !!before&&!!now&&before.nodes.length===now.nodes.length&&
      before.nodes.every((v,i)=>v===now.nodes[i])&&before.attrs.every((a,i)=>a===now.attrs[i])&&
      before.runs.length===now.runs.length&&before.runs.every((v,i)=>{
        const r=now.runs[i];
        return v.node===r.node&&v.start===r.start&&v.end===r.end&&v.marks===r.marks;
      });
  }
  function sameMarks(before,after,patch){
    if(!after)return false;
    if(!before.styled)return !after.styled;
    if(!patch)return false;
    const {start,end,length,old}=patch;
    const mask=(flow,n)=>{
      const a=new Uint8Array(n);
      for(const v of flow.runs)a.fill(v.marks,v.start,v.end);
      return a;
    };
    const left=mask(before,old),right=mask(after,length);
    const delta=length-old;
    return right.every((b,i)=>b===left[i<start?i:i<end+delta?start:i-delta]);
  }
  function plainRange(flow,start,end){
    const a=flow.runs.find(v=>v.start<=start&&start<v.end);
    const b=flow.runs.find(v=>v.start<end&&end<=v.end);
    if(!a||!b||start>=end)return;
    const range=a.node.ownerDocument.createRange();
    range.setStart(a.node,start-a.start);range.setEnd(b.node,end-b.start);
    return range;
  }
  function sameSelection(selection,range){
    if(selection?.rangeCount!==1)return false;
    const v=selection.getRangeAt(0);
    return v.startContainer===range.startContainer&&v.endContainer===range.endContainer&&
      v.startOffset===range.startOffset&&v.endOffset===range.endOffset;
  }
  // Top document only. Walk actual text nodes, never field values, ARIA
  // descriptions, canvas fallbacks or generated text. Hit testing filters
  // ordinary clipping/occlusion; the user grants access to page content.
  const proseSkip='script,style,noscript,template,canvas,audio,video,picture,svg,math,form,button,input,select,textarea,option,label,iframe,frame,embed,object,dialog,summary,[hidden],[contenteditable],[aria-hidden="true"],[role="button"],[role="textbox"],[role="searchbox"],[role="combobox"],[role="menuitem"]';
  function proseBox(node){
    const el=node.parentElement;
    if(!el||!node.isConnected||node.getRootNode()!==document||el.isContentEditable||
       !el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})||
       ancestor(el,v=>!is(v,v.localName)||v.matches(proseSkip)||protectedNode(v)||confidential(v)))return;
    const c=getComputedStyle(el),transparent=v=>v==='transparent'||/^rgba\(.*,\s*0(?:\.0+)?\)$/.test(v);
    if(c.writingMode!=='horizontal-tb'||c.pointerEvents==='none'||c.webkitTextSecurity!=='none'||
       c.textTransform!=='none'||parseFloat(c.fontSize)<6||transparent(c.color)||transparent(c.webkitTextFillColor))return;
    let left=0,top=0,right=innerWidth,bottom=innerHeight;
    for(let p=el;p;p=p.parentElement){
      const s=getComputedStyle(p);
      if(s.clipPath!=='none'||s.clip!=='auto'||s.filter!=='none'||s.maskImage!=='none'||
         s.contentVisibility==='hidden'||Number(s.opacity)<.1)return;
      if(p===document.scrollingElement||s.display==='inline'||s.overflowX==='visible'&&s.overflowY==='visible')continue;
      const r=p.getBoundingClientRect();
      if(s.overflowX!=='visible'){left=Math.max(left,r.left+p.clientLeft);right=Math.min(right,r.left+p.clientLeft+p.clientWidth);}
      if(s.overflowY!=='visible'){top=Math.max(top,r.top+p.clientTop);bottom=Math.min(bottom,r.top+p.clientTop+p.clientHeight);}
    }
    if(right>left&&bottom>top)return {left,top,right,bottom,select:c.userSelect!=='none'&&!el.closest('a,[tabindex],[draggable="true" i]')};
  }
  function proseRegions(node,meter){
    const data=node.data;
    if(!node.parentElement||node.parentElement.matches('script,style,textarea,noscript,template'))return [];
    if(data.length>65536){meter.limited=true;return [];}
    if(!data.trim()||!data.isWellFormed()||/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(data))return [];
    const el=node.parentElement;
    const range=document.createRange();
    range.selectNodeContents(node);
    const r=range.getBoundingClientRect();
    if(r.bottom<=0||r.right<=0||r.top>=innerHeight||r.left>=innerWidth||!r.width||!r.height)return [];
    const box=proseBox(node);
    if(!box)return [];
    const out=[];
    let segments;
    function scan(a,b){
      if(meter.ranges--<=0||meter.hits<=0){meter.limited=true;return;}
      range.setStart(node,a);range.setEnd(node,b);
      const rects=range.getClientRects();
      let inside=false,outside=false,hit=false,miss=false;
      for(const v of rects){
        if(v.width<=0||v.height<=0)continue;
        if(v.left<box.left||v.top<box.top||v.right>box.right||v.bottom>box.bottom)outside=true;
        if(v.right>box.left&&v.bottom>box.top&&v.left<box.right&&v.top<box.bottom)inside=true;
        if(outside&&inside)break;
      }
      if(!inside)return;
      if(!outside&&b-a<=1800){
        for(const v of rects){
          if(!v.width||!v.height)continue;
          const count=Math.max(1,Math.ceil(v.width/9));
          if((meter.hits-=count)<0){meter.limited=true;return;}
          for(let j=0;j<count;j++){
            if(front(document,v.left+v.width*(j+.5)/count,v.top+v.height*.5)===el)hit=true;
            else miss=true;
            if(hit&&miss)break;
          }
          if(hit&&miss)break;
        }
        if(!hit)return;
        if(!miss){
          const prev=out.at(-1);
          if(prev?.end===a&&b-prev.start<=1800)prev.end=b;
          else out.push({start:a,end:b,select:box.select});
          return;
        }
      }
      if(b<=a+1)return;
      segments??=new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(data);
      const cluster=segments.containing(Math.floor((a+b)/2));
      const m=cluster.index===a?a+cluster.segment.length:cluster.index;
      if(m>a&&m<b){scan(a,m);scan(m,b);}
    }
    scan(0,data.length);
    return out.flatMap(({start,end,select})=>{
      const raw=data.slice(start,end),text=raw.trim();
      if(!text)return [];
      start+=raw.length-raw.trimStart().length;
      end=start+text.length;
      range.setStart(node,start);range.setEnd(node,end);
      const rects=Array.from(range.getClientRects(),v=>[v.left,v.top,v.right,v.bottom]);
      return [{start,end,text,select,box:JSON.stringify(rects)}];
    });
  }
  // A label can wrap a textarea or another editor. Never use a field's
  // initial or current value as a searchable caption, even on its parent.
  function caption(n){
    if(!n)return '';
    if(!n.querySelector('textarea,[contenteditable]'))return n.innerText||'';
    if(!is(n,'label'))return '';
    const words=[];
    let budget=128;
    function visit(node){
      if(--budget<0)return;
      if(node.nodeType===Node.TEXT_NODE)words.push(node.data);
      else if(node.nodeType===Node.ELEMENT_NODE&&!node.matches('textarea,select,[contenteditable],[hidden],[aria-hidden="true"]')){
        for(let child=node.firstChild;child&&budget>0;child=child.nextSibling)visit(child);
      }
    }
    visit(n);
    return words.join(' ');
  }
  // Keep names and field values separate. Resolve only short, visible,
  // static references within this document or open component's own tree.
  // A hidden, missing, oversized or editable naming relation is not safe
  // enough to authorize plain text access.
  const names=new WeakMap(),single=new WeakMap();
  const cleanName=s=>s.replace(/[\s\p{Cf}\p{Cc}]+/gu,' ').trim();
  function linkedName(n){
    if(names.has(n))return names.get(n);
    const attr=n.getAttribute('aria-labelledby');
    let refs=[],name='',blocked=false;
    try{
      if(attr?.trim()){
        if(attr.length>512)throw new Error('unsafe_label');
        const keys=attr.trim().split(/\s+/);
        if(keys.length>6)throw new Error('unsafe_label');
        refs=keys.map(id=>n.getRootNode().getElementById(id));
      }else{
        const specified=n.ariaLabelledByElements;
        if(specified?.length>6)throw new Error('unsafe_label');
        if(specified?.length)refs=Array.from(specified);
      }
      let budget=96;
      function words(el){
        if(--budget<0||!is(el,el.localName)||el.shadowRoot||el.isContentEditable||
            el.matches('input,textarea,select,option,output,[contenteditable],script,style,template,noscript,slot,iframe,object,embed,[inert],[hidden],[aria-hidden="true"]'))throw new Error('unsafe_label');
        const css=el.ownerDocument.defaultView.getComputedStyle(el);
        if(css.visibility!=='visible'||css.display==='none'||Number(css.opacity)===0||
            css.webkitTextSecurity&&css.webkitTextSecurity!=='none')throw new Error('unsafe_label');
        let s='';
        for(let c=el.firstChild;c;c=c.nextSibling){
          if(--budget<0)throw new Error('unsafe_label');
          if(c.nodeType===Node.TEXT_NODE){
            if(c.length>480)throw new Error('unsafe_label');
            s+=c.data;
          }else if(c.nodeType===Node.ELEMENT_NODE&&c!==n)s+=words(c);
          if(s.length>480)throw new Error('unsafe_label');
        }
        return s;
      }
      for(const ref of refs){
        if(!ref||ref===n||!ref.isConnected||ref.getRootNode()!==n.getRootNode()||
           ref.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false||
           ancestor(ref,a=>protectedNode(a)||a.matches('[hidden],[aria-hidden="true"],[contenteditable],select,textarea,output')))throw new Error('unsafe_label');
        const part=cleanName(words(ref));
        if(!part||name.length+part.length>240)throw new Error('unsafe_label');
        name+=(name?' ':'')+part;
      }
    }catch{blocked=true;name='';}
    const value={name,refs,blocked};
    names.set(n,value);
    return value;
  }
  function outerLabel(n){
    const root=n.getRootNode(),host=root.host;
    if(!host||host.shadowRoot!==root)return '';
    const title=linkedName(host).name||host.getAttribute('aria-label');
    if(!title)return '';
    if(!single.has(root)){
      const fields=root.querySelectorAll('input:not([type="hidden"]),textarea,select,[contenteditable],slot');
      single.set(root,fields.length===1?fields[0]:null);
    }
    return single.get(root)===n?title:'';
  }
  function label(n,role){
    const text=linkedName(n).name||n.getAttribute('aria-label')||caption(n.labels?.[0])||
      (role==='Edit'&&outerLabel(n))||n.getAttribute('placeholder')||n.title||
      (['Button','Hyperlink','Text','TreeItem','TabItem','ListItem','Heading'].includes(role)?caption(n):n.id)||'';
    return cleanName(text).slice(0,120);
  }
  // Node identity alone does not capture movement between slots, hosts
  // or identically labelled forms. Do not serialize the path or its text.
  function lineage(n){
    const parts=[n.id,n.getAttribute('name'),n.getAttribute('type'),n.getAttribute('autocomplete')];
    // A live view can silently retarget the same node without changing
    // its visible name, even when no table preview was requested.
    if(is(n,'a'))parts.push(n.href,n.target,n.getAttribute('download'));
    if(is(n,'button')||is(n,'input')&&['button','submit','checkbox','radio'].includes(n.type))parts.push(n.value);
    if(n.form)parts.push(n.form,n.form.action,n.form.method,n.form.target,n.formAction,n.formMethod,n.formTarget);
    for(let i=0;n&&i<160;i++,n=parent(n)){
      parts.push(n,n.getAttribute('aria-hidden'));
      for(const key of ['data-id','data-key','data-row-key','data-record-id'])parts.push(n.getAttribute(key));
      if(!i||n.shadowRoot||is(n,'slot')||n.hasAttribute('aria-label')||n.hasAttribute('aria-labelledby')){
        const linked=linkedName(n);
        parts.push(n.id,n.getAttribute('aria-label'),n.getAttribute('aria-labelledby'),linked.name,linked.blocked,...linked.refs);
      }
    }
    return parts;
  }
  // A repeated button label is not a record key. Describe a flat table
  // only when the headings and the sibling text are actually on screen.
  // Keep node identities and binding attributes in the isolated world.
  const rowSelector='tr,[role="row"]',tableSelector='table,[role="table"],[role="grid"],[role="treegrid"]';
  const cellSelector='th,td,[role="cell"],[role="gridcell"],[role="rowheader"],[role="columnheader"]';
  const widgets='button,input,select,textarea,[contenteditable],[role="button"],[role="switch"],[role="combobox"],[role="checkbox"],[role="textbox"],[role="radio"],[role="slider"]';
  const rowHeaders=new WeakMap(),rowCache=new WeakMap(),ordinals=new Map();
  let rowWork=2400;
  function clearCell(n){
    const css=n.ownerDocument.defaultView.getComputedStyle(n);
    return css.clipPath==='none'&&css.clip==='auto'&&css.filter==='none'&&css.maskImage==='none'&&
      css.contentVisibility!=='hidden'&&Number(css.opacity)>=.9&&css.visibility==='visible';
  }
  function cellString(cell){
    const doc=cell.ownerDocument,range=doc.createRange(),frame=frames?.get(doc);
    const ox=frame?.x??0,oy=frame?.y??0;
    const outer=cell.getBoundingClientRect();
    let value='',remaining=24;
    function visit(n){
      if(--remaining<0)return false;
      if(n.nodeType===Node.TEXT_NODE){
        if(n.length>144||value.length+n.length>160)return false;
        value+=n.data;
        if(!n.data.trim())return true;
        range.selectNodeContents(n);
        const rects=range.getClientRects();
        if(!rects.length||rects.length>3)return false;
        for(const box of rects){
          if(--rowWork<0||box.width<1||box.height<4||box.left<outer.left-1||box.right>outer.right+1||
              box.top<outer.top-1||box.bottom>outer.bottom+1)return false;
          const y=Math.floor((box.top+box.bottom)/2+oy);
          for(let i=0;i<=Math.ceil(box.width/20);i++){
            if(--rowWork<0)return false;
            const x=Math.floor(box.left+ox+box.width*(i+.5)/(Math.ceil(box.width/20)+1));
            const hit=at(x,y,doc);
            if(!hit||!below(n.parentElement,hit))return false;
          }
        }
        return true;
      }
      if(n.nodeType===Node.COMMENT_NODE)return true;
      if(n!==cell&&(!is(n,n.localName)||!n.matches('span,small,time,b,strong,i,em,code,a')||n.shadowRoot||marked(n)||
          n.matches('[hidden],[aria-hidden="true"],[contenteditable],[inert],slot,[role]:not([role="link"])')))return false;
      const win=doc.defaultView,style=win.getComputedStyle(n);
      const transparent=s=>s==='transparent'||/^rgba\(.*,\s*0(?:\.0+)?\)$/.test(s);
      if(!clearCell(n)||n.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false||
          style.webkitTextSecurity!=='none'||style.writingMode!=='horizontal-tb'||style.pointerEvents==='none'||
          parseFloat(style.fontSize)<6||style.textTransform!=='none'||transparent(style.color)||transparent(style.webkitTextFillColor)||
          ['::before','::after'].some(which=>!['none','normal','""'].includes(win.getComputedStyle(n,which).content)))return false;
      for(const child of n.childNodes)if(!visit(child))return false;
      return true;
    }
    if(!visit(cell)||!value.isWellFormed()||/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))return;
    const text=cleanName(value);
    if(text.length<=100&&!sensitive.test(text.normalize('NFKC').replace(/\s/g,''))&&
        !sensitive.test(text.normalize('NFKC')))return text;
  }
  function cells(row){
    if(!row||row.children.length<2||row.children.length>12||rowWork<0)return;
    const cols=Array.from(row.children);
    if(!cols.every((c,i)=>c.matches(cellSelector)&&(!c.hasAttribute('aria-colindex')||c.getAttribute('aria-colindex')===String(i+1))&&
      !c.matches('[aria-hidden="true"],[hidden],[inert],[contenteditable],[aria-owns]')&&!marked(c)&&point(c)))return;
    return cols;
  }
  function headings(table){
    if(!rowHeaders.has(table)){
      rowHeaders.set(table,null);
      if(marked(table)||table.matches('[aria-owns],[contenteditable]')||
          table.querySelector('[colspan]:not([colspan="1"]),[rowspan]:not([rowspan="1"]),[aria-colspan]:not([aria-colspan="1"]),[aria-rowspan]:not([aria-rowspan="1"])'))return;
      const header=table.querySelector(rowSelector),cols=cells(header);
      if(!cols||header.closest(tableSelector)!==table||marked(header)||
          ancestor(header,n=>!clearCell(n)||n.matches('[aria-hidden="true"],[aria-owns],[inert],[hidden]'))||
          !cols.every(c=>c.matches('th:not([scope="row"]),[role="columnheader"]')))return;
      if(is(header.parentElement,'thead')&&header.parentElement.children.length!==1)return;
      const names=cols.map(cellString);
      if(!names.every(Boolean)||new Set(names).size!==names.length)return;
      rowHeaders.set(table,{header,names,cols});
    }
    return rowHeaders.get(table);
  }
  function describeRow(row){
    if(rowCache.has(row))return rowCache.get(row);
    rowCache.set(row,null);
    if(--rowWork<0||ancestor(row,n=>n.matches('[hidden],[aria-hidden="true"],[inert],[contenteditable],[aria-owns]'))||
        marked(row)||!point(row))return;
    const table=row.closest(tableSelector);
    if(!table||ordinals.size>=64&&!ordinals.has(table)||ancestor(row,n=>!clearCell(n)))return;
    const head=headings(table);
    if(!head||head.header===row)return;
    const cols=cells(row);
    if(!cols||head.cols.length!==cols.length)return;
    const values=[];
    for(const c of cols){
      if(c.shadowRoot||c.querySelector('iframe,object,embed,slot,table,[role="row"],[hidden],[aria-hidden="true"],input[type="password"],input[type="file"]'))return;
      const fields=c.querySelectorAll(widgets);
      if(fields.length){
        if(fields.length>6||Array.from(fields).some(f=>confidential(f)))return;
        values.push(null);
      }else{
        const value=cellString(c);
        if(value===undefined)return;
        values.push(value||null);
      }
    }
    if(!values.some(Boolean))return;
    const refs=[table,head.header,...head.cols,row,...cols],binding=[];
    for(const el of [table,row,...cols]){
      if(el.attributes.length>40)return;
      for(const a of el.attributes)if(a.name==='id'||a.name==='aria-rowindex'||a.name.startsWith('data-')){
        if(a.value.length>256||a.name.length>128)return;
        binding.push([a.name,a.value]);
      }
      binding.push(null);
    }
    const size=[...head.names,...values].reduce((n,v)=>n+(v?.length||0),0);
    if(size>480)return;
    if(!ordinals.has(table))ordinals.set(table,ordinals.size+1);
    const data={table:ordinals.get(table),headings:head.names,values};
    const result={refs,cols,data,size,stamp:JSON.stringify([head.names,values,binding])};
    rowCache.set(row,result);
    return result;
  }
  function rowOf(node){
    const cell=node.closest(cellSelector),row=cell?.parentElement;
    if(!row?.matches(rowSelector))return;
    const record=describeRow(row);
    if(!record)return;
    const column=record.cols.indexOf(cell)+1;
    if(column)return {...record,column};
  }
  function boundRow(entry){
    const saved=entry.record;
    if(!saved)return true;
    const now=rowOf(entry.node);
    return now&&now.column===saved.column&&now.stamp===saved.stamp&&now.refs.length===saved.refs.length&&
      now.refs.every((r,i)=>r===saved.refs[i]);
  }
  function attached(entry){
    if(!boundRow(entry))return false;
    if(!entry.path)return true;
    const now=lineage(entry.node);
    return now.length===entry.path.length&&now.every((x,i)=>x===entry.path[i]);
  }
  // A native HTML draggable and an explicitly named list or group can be
  // addressed by control reference. Never turn an arbitrary link, selection,
  // media element, editable region or file input into a drag source.
  const dropZones='[role="group"],[role="list"],[role="listbox"],[role="grid"],[role="region"],ul,ol,section';
  const sensitiveDrag='a,button,img,video,audio,input,textarea,select,form,[contenteditable],iframe,frame,object,embed';
  function dropRole(n){
    if(n.ownerDocument!==document||!(n instanceof HTMLElement)||n.isContentEditable)return;
    const source=n.draggable&&n.matches('[draggable="true" i]');
    if(!source&&!(n.matches(dropZones)&&n.getAttribute('aria-label')?.trim()))return;
    if(ancestor(n,a=>protectedNode(a)||a.matches(sensitiveDrag+',:disabled,[aria-hidden="true"],[aria-readonly="true"]')||
       getComputedStyle(a).visibility!=='visible'||Number(getComputedStyle(a).opacity)===0)||
       n.querySelector(sensitiveDrag)||confidential(n))return;
    if(source&&label(n,'ListItem'))return 'ListItem';
    if(!source&&label(n,'List'))return 'List';
  }
  function choices(node){
    if(!(is(node,'select'))||node.multiple||node.options.length>100)return;
    return Array.from(node.options,(o,optionIndex)=>({optionIndex,
      label:o.label.replace(/[\s\p{Cf}\p{Cc}]+/gu,' ').trim().slice(0,120),
      disabled:o.matches(':disabled')||o.hidden||!!o.closest('optgroup[hidden]'),selected:o.selected}));
  }
  function keys(role,type){
    if(formatted.has(type))return [];
    if(type)return ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'];
    switch(role){
      case 'Button':return ['Enter','Space','Escape'];
      case 'Hyperlink':return ['Enter','Escape'];
      case 'RadioButton':case 'CheckBox':return ['Space'];
      default:return [];
    }
  }
  function slider(node){
    if(!is(node,'input')||node.type!=='range'||node.disabled||node.readOnly||node.getAttribute('aria-readonly')==='true')return;
    const numeric=(text,otherwise)=>text===''?otherwise:
      /^-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(text)?Number(text):NaN;
    const min=numeric(node.min,0),max=numeric(node.max,100),value=node.valueAsNumber;
    const step=node.step==='any'?0:numeric(node.step,1);
    const base=node.min!==''?min:numeric(node.defaultValue,0);
    if(![min,max,value,step,base].every(x=>Number.isFinite(x)&&Math.abs(x)<=1e12)||
       max<=min||min>value||value>max||step<0||node.step!=='any'&&step===0)return;
    return {min,max,value,step,base};
  }
  function controlState(n){
    if(is(n,'summary')&&n.parentElement?.tagName==='DETAILS'&&
      n.parentElement.querySelector('summary')===n)return n.parentElement.open?'expanded':'collapsed';
    if(n.matches('button,[role="button"],[role="treeitem"]')&&!n.hasAttribute('aria-haspopup')&&
        !n.matches('a[href],input,button[type="submit"]')&&!(n.form&&n.type==='submit')){
      const state=n.getAttribute('aria-expanded');
      if(state==='true'||state==='false')return state==='true'?'expanded':'collapsed';
    }
    if(n.matches('[role="option"],[role="tab"],[role="treeitem"]')&&n.hasAttribute('aria-selected'))
      return n.getAttribute('aria-selected')==='true'?'selected':'unselected';
    if(n.matches('[role="checkbox"],[role="switch"],[role="radio"]')&&n.hasAttribute('aria-checked'))
      return n.getAttribute('aria-checked')==='mixed'?'mixed':n.getAttribute('aria-checked')==='true'?'checked':'unchecked';
    if(is(n,'select'))return 'selected:'+n.selectedIndex;
    if(is(n,'input')&&['checkbox','radio'].includes(n.type))
      return n.indeterminate?'mixed':n.checked?'checked':'unchecked';
  }
  function point(node){
    if(!node?.isConnected||node.matches(':disabled')||
      node.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false)return;
    const doc=node.ownerDocument,frame=frames?.get(doc);
    if(doc!==document&&!frame)return;
    const r=node.getBoundingClientRect(),ox=frame?.x??0,oy=frame?.y??0;
    const clip=frame?.clip??rootBounds;
    const left=Math.max(clip.left,r.left+ox),top=Math.max(clip.top,r.top+oy);
    const right=Math.min(clip.right,r.right+ox),bottom=Math.min(clip.bottom,r.bottom+oy);
    const x=Math.floor((left+right)/2),y=Math.floor((top+bottom)/2);
    if(x<1||y<1||x>=innerWidth-1||y>=innerHeight-1||x<left||y<top||x>=right||y>=bottom)return;
    if(!below(node,at(x,y,doc)))return;
    const css=doc.defaultView.getComputedStyle(node);
    if(css.visibility!=='visible'||Number(css.opacity)===0)return;
    return {x,y};
  }
  function offsets(node){
    const values=[],doc=node.ownerDocument;
    for(let n=node;n&&n!==doc.scrollingElement;n=parent(n)){
      if(n.scrollHeight>n.clientHeight||n.scrollWidth>n.clientWidth)values.push([n,n.scrollTop,n.scrollLeft]);
    }
    if(doc.scrollingElement)values.push([doc.scrollingElement,doc.defaultView.scrollY,doc.defaultView.scrollX]);
    if(doc!==document&&frames?.has(doc))values.push(...offsets(frames.get(doc).frame));
    return values;
  }
  const same=entries=>entries.every(([n,t,l])=>n.isConnected&&Math.abs(n.scrollTop-t)<1&&Math.abs(n.scrollLeft-l)<1);
  function scrollable(n,horizontal){
    return horizontal?n.scrollWidth>n.clientWidth&&/auto|scroll/.test(n.ownerDocument.defaultView.getComputedStyle(n).overflowX):
      n.scrollHeight>n.clientHeight&&/auto|scroll/.test(n.ownerDocument.defaultView.getComputedStyle(n).overflowY);
  }
  // Answer in visual directions. The origin for RTL and reverse flex
  // scrollers can be the right or bottom edge, with negative offsets.
  const extentOf=(n,role)=>{
    const v=role==='Document'?n.ownerDocument.scrollingElement:n;
    return v&&[v.scrollWidth,v.scrollHeight,v.clientWidth,v.clientHeight].join('/');
  };
  function areaEditor(n){
    if(!is(n,'textarea')&&!(n.hasAttribute('contenteditable')&&n.isContentEditable))return false;
    const mask=n.ownerDocument.defaultView.getComputedStyle(n).webkitTextSecurity;
    return !partialEditor(n)&&!confidential(n)&&(!mask||mask==='none')&&
      !ancestor(n,v=>protectedNode(v)||v.matches('[aria-hidden="true"]'));
  }
  function directions(node,role,metric){
    const doc=node.ownerDocument,w=doc.defaultView;
    const root=role==='Document',n=root?doc.scrollingElement:node;
    if(!n||!w)return [];
    const style=w.getComputedStyle(n),out=[];
    const flex=style.display.includes('flex');
    const vertical=/^(vertical|sideways)/.test(style.writingMode);
    const rtl=style.direction==='rtl';
    for(const x of [false,true]){
      const extent=x?n.scrollWidth-n.clientWidth:n.scrollHeight-n.clientHeight;
      if(extent<=0)continue;
      const overflow=x?'overflowX':'overflowY';
      if(root){
        let mode=style[overflow];
        if(mode==='visible'&&doc.body)mode=w.getComputedStyle(doc.body)[overflow];
        if(mode==='hidden'||mode==='clip')continue;
      }else if(!scrollable(n,x))continue;
      const inline=x!==vertical;
      const inverse=inline?rtl!==(style.writingMode==='sideways-lr'):style.writingMode.endsWith('-rl');
      const flipped=flex&&style.flexDirection===(inline?'row-reverse':'column-reverse');
      const pos=(x?n.scrollLeft:n.scrollTop)+(inverse!==flipped?extent:0);
      if(metric&&!x)metric.verticalPercent=100*Math.min(1,Math.max(0,pos/extent));
      if(pos>0.5)out.push(x?'left':'up');
      if(pos<extent-0.5)out.push(x?'right':'down');
    }
    return out;
  }
  if(op==='inspect'){
    const uid=()=>crypto.randomUUID?.()||'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g,()=>
      (crypto.getRandomValues(new Uint8Array(1))[0]&15).toString(16));
    const dropNodes=new Set();
    const nodes=new Map(),items=[],maxItems=args.scanMore===true?320:140;
    const previous=globalThis[key];
    const request=args.pageRead&&args.allowRead&&args.scanMore&&args.fieldPage?.readKey?args.fieldPage:null;
    const reader=request&&previous?.snapshot===request.webSnapshot&&previous?.nodes?.get(request.readKey);
    if(request&&(!reader?.canPage||reader.role!=='Edit'))return error('web_view_changed');
    const state=globalThis[key]={snapshot:uid(),nodes,frames,view:view(),allowEdit:args.allowEdit===true};
    // Keep the document and viewport guard for coordinates, but do not walk
    // the DOM, query editor values or mint field tokens for a visual-only read.
    if(args.screenOnly===true)return {items:[],snapshot:state.snapshot,width:innerWidth,height:innerHeight};
    if(args.passages===true){
      if(!args.allowRead||!args.textRange||request||args.scanMore||!document.body||visualViewport?.scale!==1)
        return error('invalid_control');
      state.passages=true;
      const meter={ranges:2400,hits:12500,limited:false};
      const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
      let remaining=6500,room=3600;
      walks:for(let t;(t=walker.nextNode());){
        if(--remaining<0||items.length>=80||!room||meter.ranges<=0||meter.hits<=0){meter.limited=true;break;}
        for(const v of proseRegions(t,meter)){
          if(items.length>=80||room<v.text.length){meter.limited=true;break walks;}
          const key=uid(),node=t.parentElement;
          room-=v.text.length;
          nodes.set(key,{doc:document,node,t,source:t.data,v,offsets:offsets(node)});
          items.push({key,role:'Text',text:v.text,...v.select?{textRange:true}:{}});
        }
      }
      return {items,snapshot:state.snapshot,passages:true,width:innerWidth,height:innerHeight,...meter.limited?{limited:true}:{}};
    }
    let optionsLeft=240,fieldsLeft=4,charactersLeft=3600;
    const fieldPage=args.allowRead===true&&args.scanMore===true&&args.fieldPage;
    const fold=v=>v.normalize('NFC').toLowerCase();
    let matched=0;
    function include(role,label){
      if(!fieldPage)return true;
      if(fieldPage.role&&fieldPage.role.toLowerCase()!==role.toLowerCase()||
        fieldPage.caption&&!fold(label).includes(fold(fieldPage.caption)))return false;
      const i=matched++-fieldPage.offset;
      return i>=0&&i<fieldPage.limit;
    }
    function sameContainer(doc){
      if(doc===document)return true;
      let old=previous.frames?.get(doc),now=frames.get(doc);
      if(!old||!now)return false;
      while(old&&now){
        if(!sameFrame(old,now))return false;
        old=old.outer;now=now.outer;
      }
      return !old&&!now;
    }
    function add(node,role,transfer,host){
      if(items.length>=maxItems||!node||dropNodes.has(node)||
        ancestor(node,v=>v!==node&&v!==host&&v.matches('[contenteditable]')||v.matches('[aria-hidden="true"]')))return;
      const p=point(node);
      if(!p)return;
      const name=label(node,role);
      const same=reader&&reader.node===node&&reader.doc===node.ownerDocument&&
        reader.name===name&&attached(reader)&&sameContainer(reader.doc)&&role==='Edit'&&reader.domId===node.id;
      const id=same?request.readKey:uid();
      let type=role==='Edit'?editType(node,host):null;
      const inline=args.inlineText===true;
      const flow=type==='plain'?plainFlow(node,false,inline):undefined;
      if(host&&!flow)return;
      if(type==='plain'&&!flow){
        if(inline&&args.allowRead&&!request&&node.children.length>1&&node.children.length<=256&&
           node.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,ul,ol,blockquote,figure),:scope > p img')){
          for(const paragraph of node.children){
            if(is(paragraph,'p'))add(paragraph,'Edit',undefined,node);
          }
        }
        type=null;
      }
      const format=inputFormat(node,type);
      let editable=!!type&&(state.allowEdit||read(node,type)==='');
      const available=host?[]:keys(role,type),checked=controlState(node),range=slider(node);
      if(role==='Slider'&&!range)return;
      const targeted=!request&&include(role,name);
      let text;
      if(targeted&&args.allowRead===true&&fieldsLeft>0&&(format||['text','search','textarea','plain'].includes(type))&&
        !/pass(?:word|code)?|token|secret|(?:^|\W)(otp|pin|cvv|cvc)(?:$|\W)|card.?number|密码|密钥|口令|验证码|银行卡/i.test(
          [name,node.id,node.getAttribute('name'),node.getAttribute('autocomplete')].join(' '))){
        const value=read(node,type);
        if(value.length<=Math.min(charactersLeft,1800)){
          text=value;fieldsLeft--;charactersLeft-=text.length;
        }
      }
      // Enter can submit a form. Offer it only for a complete, authorized,
      // nonblank single-line value. Never infer the value from the prompt.
      const submit=text?.trim()&&['text','search'].includes(type)&&node.validity.valid?
        {value:text,form:node.form,action:node.form?.action,method:node.form?.method,target:node.form?.target}:undefined;
      if(submit)available.push('Enter');
      if((host||flow?.styled)&&!text)editable=false;
      let options=choices(node);
      if(options?.length>optionsLeft)options=undefined;
      if(options)optionsLeft-=options.length;
      const original=options&&Array.from(node.options,o=>[o,o.value,o.label]);
      const doc=node.ownerDocument,frame=frames.get(doc);
      if(transfer)dropNodes.add(node);
      const textRange=!host&&args.textRange===true&&!!text&&['text','search','textarea','plain'].includes(type)&&!confidential(node);
      const area=args.scrollMetrics===true&&role==='Edit'&&areaEditor(node);
      // Page reads re-resolve the very same element and document. This is a
      // separate, non-editable result, never a prefix in item.text.
      const canPage=!!(args.pageRead&&args.allowRead&&(same||targeted)&&text===undefined&&area&&
        !node.matches(':disabled')&&!/(password|one-time-code|cc-|webauthn)/i.test(node.getAttribute('autocomplete')||'')&&
        (is(node,'textarea')||plainFlow(node,true,inline)));
      let pageValue;
      if(same&&canPage){
        const value=read(node,is(node,'textarea')?'textarea':'plain');
        if(value.length<=65536)pageValue=value;
      }
      const scrollArea=area||['List','Document'].includes(role);
      const metric=args.scrollMetrics===true?{}:undefined;
      const scrollDirections=scrollArea?directions(node,role,metric):undefined;
      const extent=scrollArea&&metric?extentOf(node,role):undefined;
      nodes.set(id,{node,doc,p,path:lineage(node),paragraphHost:host,flow,submit,area,extent,textRange,transfer,...canPage?{canPage,domId:node.id}:{},...transfer?{host:node.parentNode,domId:node.id}:{},role,name,type,format,editable,options,original,checked,available,range,offsets:offsets(node)});
      items.push({role,key:id,...editable&&(host||flow?.styled)?{patchOnly:true}:{},...canPage?{canPage}:{},...pageValue!==undefined?{pageValue}:{},...metric,...scrollDirections?{scrollDirections}:{},...p,...transfer?{transfer}:{},...frame?{frame:frame.ordinal}:{},label:name,editable,...format?{format}:{},...text!==undefined?{text}:{},...textRange?{textRange:true}:{},...checked?{state:checked}:{},
        ...range?{range}:{},...available.length?{keys:available}:{},...options?{options}:{}});
    }
    const rows=args.tableRows===true&&args.allowRead===true&&!request;
    const rowsOnly=rows&&fieldPage?.role?.toLowerCase()==='row';
    const controls=[],areas=[],lines=[],records=[];
    // Bound the work even on large virtualized applications. Open shadow
    // trees belong to this document. Never try to pierce a closed root.
    const trees=[document];
    let budget=18000,framesLeft=32;
    for(let i=0;i<trees.length&&budget>0;i++){
      const walker=(trees[i].ownerDocument||trees[i]).createTreeWalker(trees[i],NodeFilter.SHOW_ELEMENT);
      for(let n;budget-->0&&(n=walker.nextNode());){
        if(args.frames===true&&is(n,'iframe')&&frames.size<8&&framesLeft-->0&&trees.length<192&&
            (n.ownerDocument===document||args.nested===true&&frames.get(n.ownerDocument)?.depth<4)){
          const info=frameInfo(n);
          if(info&&!frames.has(info.doc)){
            frames.set(info.doc,{...info,ordinal:frames.size+1,node:n,path:lineage(n)});
            trees.push(info.doc);
          }
        }
        if(n.shadowRoot&&trees.length<192)trees.push(n.shadowRoot);
        if(rowsOnly){
          if(records.length<1500&&n.matches(rowSelector))records.push(n);
          continue;
        }
        if(controls.length<2500&&(args.cards===true&&n.matches('[draggable="true" i]')||n.matches('input:not([type="hidden"]),textarea,select,button,a[href],[contenteditable],[role="button"],[role="checkbox"],[role="radio"],summary,[role="treeitem"],[role="tab"],[role="switch"],[role="option"],[role="link"]')))controls.push(n);
        if(areas.length<1500&&(args.cards===true&&n.matches(dropZones)&&n.hasAttribute('aria-label')||n.shadowRoot||n.matches('main,section,div,ul,ol,pre,[role="region"],[role="list"],[role="grid"],[role="listbox"]')))areas.push(n);
        if(lines.length<1800&&n.matches('h1,h2,h3,h4,p,label,th,td,li,article>div,section>div'))lines.push(n);
      }
    }
    let limited=budget<=0||trees.length>=192||controls.length>=2500||areas.length>=1500||lines.length>=1800||
      framesLeft<=0||frames.size>=8;
    if(rowsOnly){
      let used=0;
      const offset=fieldPage.offset,limit=fieldPage.limit;
      for(const n of records){
        if(items.length>=maxItems||rowWork<=0){limited=true;break;}
        const record=describeRow(n);
        if(!record)continue;
        const expose=!fieldPage.caption&&items.length>=offset&&items.length<offset+limit;
        if(expose){
          if(used+record.size>charactersLeft){limited=true;break;}
          used+=record.size;
        }
        const frame=frames.get(n.ownerDocument);
        // An index, not an action target. No entry in state.nodes.
        items.push({role:'Row',key:uid(),label:'',...frame?{frame:frame.ordinal}:{},...expose?{rowContext:record.data}:{}});
      }
      return {items,snapshot:state.snapshot,width:innerWidth,height:innerHeight,scanMore:true,
        ...limited||records.length===1500||rowWork<=0?{limited:true}:{}};
    }
    for(const n of controls){
      if(items.length>=maxItems-12){limited=true;break;}
      if(is(n,'input')&&['password','file','hidden'].includes(n.type))continue;
      if(args.cards===true&&n.matches('[draggable="true" i]')&&dropRole(n)==='ListItem'){add(n,'ListItem','drag');continue;}
      const role=n.getAttribute('role');
      if(is(n,'textarea')||is(n,'input')&&(['text','search','url','tel'].includes(n.type)||formatted.has(n.type))||
        n.hasAttribute('contenteditable')&&n.isContentEditable)add(n,'Edit');
      else if(is(n,'a')||role==='link')add(n,'Hyperlink');
      else if(role==='treeitem')add(n,'TreeItem');
      else if(role==='tab')add(n,'TabItem');
      else if(role==='option')add(n,'ListItem');
      else if(is(n,'select'))add(n,'ComboBox');
      else if(is(n,'input')&&n.type==='range')add(n,'Slider');
      else if(n.type==='radio'||role==='radio')add(n,'RadioButton');
      else if(n.type==='checkbox'||role==='checkbox'||role==='switch')add(n,'CheckBox');
      else if(is(n,'input')?['button','submit','reset'].includes(n.type):n.matches('button,summary,[role="button"]'))add(n,'Button');
    }
    for(const n of areas){
      if(items.length>=maxItems-1){limited=true;break;}
      if(args.cards===true&&n.hasAttribute('aria-label')&&dropRole(n)==='List'){add(n,'List','drop');continue;}
      if(n.clientHeight>30&&!(args.scrollMetrics===true&&n.hasAttribute('contenteditable'))&&
        (scrollable(n,false)||scrollable(n,true)))add(n,'List');
    }
    add(document.documentElement,'Document');
    for(const info of frames.values())add(info.doc.documentElement,'Document');
    for(const n of lines){
      if(items.length>=maxItems){limited=true;break;}
      if(args.tableRows===true&&n.closest(rowSelector))continue;
      if(n.childElementCount>3||!n.textContent.trim()||ancestor(n,a=>a.matches('form[hidden],button,summary,a,[role="treeitem"],[role="button"],[role="tab"],[role="option"],[aria-hidden="true"],[contenteditable]')))continue;
      add(n,'Text');
    }
    if(rows){
      matched=0;
      for(const item of items){
        if(!include(item.role,item.label)||!['Button','Hyperlink','Edit','ComboBox','CheckBox','RadioButton','Slider'].includes(item.role))continue;
        const entry=nodes.get(item.key);
        const record=rowOf(entry.node);
        if(!record||record.size>charactersLeft)continue;
        charactersLeft-=record.size;
        item.rowContext={...record.data,column:record.column};
        entry.record=record;
      }
    }
    return {items,snapshot:state.snapshot,width:innerWidth,height:innerHeight,...args.scanMore?{scanMore:true}:{},...limited?{limited:true}:{}};
  }
  const state=globalThis[key];
  if(!state||state.snapshot!==args.snapshot)return error('web_view_changed');
  if(op==='scrolled'){
    if(state.scrollFrame&&!current(state.scrollFrame))return error('web_view_changed');
    const moved=state.scroll?.some(([n,t,l])=>n.isConnected&&
      (args.axis==='x'?n.scrollLeft-l:n.scrollTop-t)*args.direction>0.5);
    return {moved:!!moved};
  }
  const entry=state.nodes.get(args.key),doc=entry?.doc??document;
  if(entry&&(!attached(entry)||entry.node.ownerDocument!==doc||doc!==document&&(!frames?.has(doc)||!current(frames.get(doc)))))
    return error('web_view_changed');
  if(op==='ranged'){
    const n=entry?.node,fresh=n?.isConnected&&slider(n);
    return {confirmed:!!fresh&&fresh.value===args.value&&fresh.min===entry.range?.min&&fresh.max===entry.range?.max};
  }
  if(op==='expansion'){
    const n=entry?.node;
    return {confirmed:n?.isConnected===true&&n.ownerDocument===doc&&
      controlState(n)===(args.open?'expanded':'collapsed')};
  }
  if(op==='chosen'){
    const n=entry?.node,i=args.optionIndex;
    return {confirmed:n?.isConnected===true&&n.ownerDocument===doc&&n.selectedIndex===i&&
      n.options[i]===entry.original[i][0]&&n.options[i].value===entry.original[i][1]};
  }
  if(op==='written'){
    const n=entry?.node;
    return {confirmed:!!entry?.type&&editType(n,entry.paragraphHost)===entry.type&&read(n,entry.type)===args.value&&
      (entry.type!=='plain'||sameMarks(entry.flow,plainFlow(n,false,entry.flow.extended),entry.patch))&&
      (!entry.format||n.validity.valid&&JSON.stringify(inputFormat(n,entry.type))===JSON.stringify(entry.format))};
  }
  if(state.view!==view()||visualViewport?.scale!==1)return error('web_view_changed');
  if(op==='frame')return {valid:true,...document.fullscreenElement?{pageFullscreen:true}:{},
    ...window.length>0?{hasSubframes:true}:{}};
  function spanStart(text,piece){
    if(args.matchAt===undefined){
      const i=text.indexOf(piece);
      return i===text.lastIndexOf(piece)?i:-1;
    }
    const i=args.matchAt;
    return Number.isSafeInteger(i)&&i>=0&&text.slice(i,i+piece.length)===piece?i:-1;
  }
  if(state.passages){
    if(!entry||!['textRange','selectedText','copyText'].includes(op)||!entry.v.select)return error('invalid_control');
    const {node,t,source,v}=entry,{expected,piece}=args;
    if(!node.isConnected||t.parentElement!==node||t.data!==source||!same(entry.offsets)||v.text!==expected)
      return error('web_view_changed');
    const live=proseRegions(t,{ranges:2400,hits:12500}).some(now=>now.start===v.start&&now.end===v.end&&
      now.text===v.text&&now.select&&now.box===v.box);
    if(!live)return error('web_view_changed');
    if(typeof piece!=='string'||!piece)return error('invalid_control');
    const start=v.start+spanStart(expected,piece),end=start+piece.length;
    const spans=new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(source);
    if(start<v.start||spans.containing(start)?.index!==start||
       end!==source.length&&spans.containing(end)?.index!==end)return error('invalid_control');
    const range=document.createRange(),sel=window.getSelection();
    range.setStart(t,start);range.setEnd(t,end);
    if(op==='copyText')return {confirmed:range.toString()===piece};
    if(op==='textRange'){
      const a=active();
      if(!sel||sel.rangeCount>1||!sel.isCollapsed&&!sameSelection(sel,range)||
         a&&(a.isContentEditable||a.matches('input,select,textarea,iframe,[role="textbox"]')))return error('control_changed');
      if(!sameSelection(sel,range)){sel.removeAllRanges();sel.addRange(range);}
    }
    return {confirmed:sameSelection(sel,range)&&sel.toString()===piece&&t.data===source&&same(entry.offsets)};
  }
  if(op==='drop'){
    // A semantic HTML drag is local to this one document. All handlers run
    // synchronously. No OS drag loop, clipboard, external files or serialized
    // payload. Never fall back to pointer input if the destination refuses.
    const src=entry,dst=state.nodes.get(args.toKey);
    if(!src?.transfer||src.transfer!=='drag'||!dst?.transfer||src.doc!==document||dst.doc!==document||
       below(src.node,dst.node)||below(dst.node,src.node))return error('invalid_control');
    const live=t=>{
      const p=point(t.node);
      return p&&p.x===t.p.x&&p.y===t.p.y&&t.node.parentNode===t.host&&t.node.id===t.domId&&
        attached(t)&&same(t.offsets)&&dropRole(t.node)===t.role&&label(t.node,t.role)===t.name&&controlState(t.node)===t.checked;
    };
    const fresh=()=>location.href===url&&state.view===view()&&globalThis[key]===state&&live(src)&&live(dst);
    if(!fresh())return error('web_view_changed');
    const data=new DataTransfer();
    const fire=(t,type)=>t.node.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:type!=='dragend'&&type!=='dragleave',
      composed:true,dataTransfer:data,view:window,clientX:t.p.x,clientY:t.p.y,buttons:type==='dragend'||type==='drop'?0:1}));
    if(!fire(src,'dragstart'))return error('drop_refused');
    let entered=false,delivered=false;
    try{
      if(!fresh())return error('web_view_changed');
      if(data.files.length||data.items.length>16||Array.from(data.items).some(item=>item.kind!=='string'||
         /^(text\/(html|uri-list)|downloadurl|files)$/i.test(item.type)))return error('drop_refused');
      entered=true;fire(dst,'dragenter');
      if(!fresh())return error('web_view_changed');
      if(fire(dst,'dragover'))return error('drop_refused');
      if(!fresh())return error('web_view_changed');
      delivered=true;fire(dst,'drop');
      return {sent:true};
    }finally{
      if(!delivered){
        data.dropEffect='none';
        if(entered&&dst.node.isConnected&&dst.node.ownerDocument===document)fire(dst,'dragleave');
      }
      if(src.node.ownerDocument===document)fire(src,'dragend');
    }
  }
  if(op==='path'){
    // Check every waypoint and sample the connecting lines in this document
    // before pressing. A forbidden point aborts the entire gesture.
    const pts=args.points;
    if(!Array.isArray(pts)||pts.length<3||pts.length>130)return error('invalid_coordinates');
    let budget=24000;
    for(let i=1;i<pts.length;i++){
      const a=pts[i-1],b=pts[i],count=Math.max(1,Math.ceil(Math.hypot(a.x-b.x,a.y-b.y)/8));
      if(!Number.isInteger(count)||count>1500||(budget-=count)<0)return error('invalid_coordinates');
      for(let j=0;j<=count;j++){
        const x=Math.round(a.x+(b.x-a.x)*j/count),y=Math.round(a.y+(b.y-a.y)*j/count);
        if(!at(x,y))return error('invalid_coordinates');
      }
    }
    return {valid:true};
  }
  let p;
  if(args.key){
    const n=entry?.node;
    p=point(n);
    if(!p||!same(entry.offsets)||p.x!==entry.p.x||p.y!==entry.p.y||entry.name!==label(n,entry.role))
      return error('web_view_changed');
    if(controlState(n)!==entry.checked)return error('control_changed');
    if(op==='textRange'||op==='selectedText'||op==='copyText'){
      const {expected,piece}=args;
      if(!entry.textRange||editType(n)!==entry.type||confidential(n)||typeof piece!=='string'||!piece||
          typeof expected!=='string'||!expected)return error('invalid_control');
      if(read(n,entry.type)!==expected)return error(op==='textRange'?'text_changed':'action_unverified');
      const start=spanStart(expected,piece),end=start+piece.length;
      const parts=new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(expected);
      if(start<0||parts.containing(start)?.index!==start||
          end!==expected.length&&parts.containing(end)?.index!==end)return error('invalid_control');
      if(entry.type==='plain'){
        if(!sameFlow(entry.flow,plainFlow(n,false,entry.flow.extended)))return error('control_changed');
        const range=plainRange(entry.flow,start,end),sel=doc.defaultView.getSelection();
        // Range.toString() drops line breaks between block elements.
        // Use the checked innerText and its validated DOM endpoints.
        if(op==='copyText')return {confirmed:!!range&&read(n,entry.type).slice(start,end)===piece};
        if(!range||!sel)return error('invalid_selection');
        if(op==='textRange'){
          if(sel.rangeCount>1||!sel.isCollapsed&&(!n.contains(sel.anchorNode)||!n.contains(sel.focusNode)))return error('control_changed');
          sel.removeAllRanges();sel.addRange(range);
        }
        return {confirmed:sameSelection(sel,range)&&sel.toString()===piece&&read(n,entry.type)===expected&&n.isConnected&&sameFlow(entry.flow,plainFlow(n,false,entry.flow.extended))};
      }
      // Native text controls need no focus, key events or clipboard access.
      if(op==='copyText')return {confirmed:n.value.slice(start,end)===piece};
      if(op==='textRange')n.setSelectionRange(start,end);
      return {confirmed:n.selectionStart===start&&n.selectionEnd===end&&n.value===expected&&n.isConnected};
    }
    if(op==='range'){
      const range=slider(n),v=args.value;
      if(!range||!entry.range||JSON.stringify(range)!==JSON.stringify(entry.range))return error('control_changed');
      if(!Number.isFinite(v)||v<range.min||v>range.max)return error('invalid_control');
      // Let the browser apply its own step precision to a detached clone.
      // Never round a value on the user's live control.
      const probe=n.cloneNode(false);
      probe.valueAsNumber=v;
      if(probe.valueAsNumber!==v)return error('invalid_control');
      if(v!==range.value){
        n.valueAsNumber=v;
        if(n.valueAsNumber!==v)return error('action_unverified');
        n.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
        if(n.isConnected&&n.ownerDocument===doc&&n.valueAsNumber===v)n.dispatchEvent(new Event('change',{bubbles:true}));
      }
      return {set:true};
    }
    if(op==='disclosure'){
      if(entry.checked!==(args.open?'collapsed':'expanded'))return error('control_changed');
      // The center of a large tree row can hit an unrelated nested action.
      const hit=at(p.x,p.y,doc);
      if(hit?.closest('a,button,input,summary,[role="button"],[role="treeitem"]')!==n)return error('invalid_control');
    }
    if(op==='choose'){
      const i=args.optionIndex;
      if(!entry.options?.[i]||entry.options[i].disabled||JSON.stringify(choices(n))!==JSON.stringify(entry.options)||
        !entry.original.every(([o,v,l],j)=>o===n.options[j]&&o.value===v&&o.label===l))return error('control_changed');
      if(n.selectedIndex!==i){
        n.selectedIndex=i;
        n.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
        if(n.isConnected&&n.selectedIndex===i)n.dispatchEvent(new Event('change',{bubbles:true}));
      }
      return {selected:true};
    }
    if(op==='keyfocus'||op==='keyready'){
      if(!entry.available.includes(args.pressKey)||entry.type&&editType(n)!==entry.type)return error('invalid_control');
      if(entry.type==='plain'&&!sameFlow(entry.flow,plainFlow(n,false,entry.flow.extended)))return error('control_changed');
      const saved=entry.submit;
      const unchanged=()=>args.pressKey!=='Enter'||!entry.type||saved&&n.value===saved.value&&n.validity.valid&&
        n.form===saved.form&&n.form?.action===saved.action&&n.form?.method===saved.method&&n.form?.target===saved.target;
      if(!unchanged())return error('control_changed');
      if(op==='keyfocus')n.focus({preventScroll:true});
      if(active(doc)!==n)return error('invalid_control');
      if(!unchanged())return error('control_changed');
    }
    if(args.write){
      if(!entry.editable||!entry.type||editType(n,entry.paragraphHost)!==entry.type)return error('invalid_control');
      const current=read(n,entry.type);
      if(args.mode==='empty'){
        if(current!=='')return error('nonempty_document');
      }else if(!state.allowEdit||current!==args.expected)return error('text_changed');
      if(entry.type==='plain'&&!sameFlow(entry.flow,plainFlow(n,false,entry.flow.extended)))return error('control_changed');
      if(entry.paragraphHost||entry.flow?.styled){
        if(args.mode!=='patch'||args.multilinePatch!==false||!entry.flow.runs.some(v=>
          v.start<=args.start&&args.start<args.end&&args.end<=v.end))return error('invalid_write');
        if(op==='ready')entry.patch={start:args.start,end:args.end,length:args.length,old:current.length};
      }
      if(n.maxLength>=0&&args.length>n.maxLength||is(n,'input')&&args.multiline)return error('invalid_write');
      if(entry.format){
        // These HTML controls have no setSelectionRange. Validate a detached
        // copy with the browser's parser and constraint rules first.
        const before=entry.format;
        if(op!=='formatted'||!['empty','replace'].includes(args.mode)||typeof args.value!=='string'||
           !/^[0-9+.:TWeE-]{1,64}$/.test(args.value))return error('invalid_write');
        if(JSON.stringify(inputFormat(n,entry.type))!==JSON.stringify(before)||
           n.validity.badInput||n.validity.customError)return error('control_changed');
        const probe=n.cloneNode(false);
        probe.value=args.value;
        if(!probe.willValidate||probe.value!==args.value||!probe.validity.valid||!Number.isFinite(probe.valueAsNumber))
          return error('invalid_write');
        if(current!==args.value){
          n.value=args.value;
          if(n.value!==args.value||!n.validity.valid)return error('write_unverified');
          n.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
          if(n.isConnected&&n.ownerDocument===doc&&n.value===args.value&&editType(n)===entry.type)
            n.dispatchEvent(new Event('change',{bubbles:true}));
        }
        return {set:true};
      }
      if(op==='formatted'||formatted.has(entry.type))return error('invalid_control');
      const editor=entry.paragraphHost||n;
      if(op==='focus'){
        // A click can itself erase a search box (its native clear button)
        // or start an unrelated action on an enclosing control.
        editor.focus({preventScroll:true});
        if(active(doc)!==editor)return error('invalid_control');
      }else if(op==='focused'||op==='ready'){
        if(active(doc)!==editor)return error('invalid_control');
        const append=args.mode==='append',patch=args.mode==='patch';
        const start=patch?args.start:append?current.length:0,end=patch?args.end:current.length;
        if(entry.type==='plain'){
          const lines=entry.flow.runs;
          const literal=entry.flow.extended&&lines[0]?.start===0&&lines.at(-1).end===current.length;
          const range=patch?plainRange(entry.flow,start,end):literal?plainRange(entry.flow,0,end):doc.createRange();
          if(!range)return error('invalid_control');
          if(!patch){
            // An editor can normalize a root-wide selection back into its
            // paragraph. Address the empty insertion point or literal ends
            // directly so the second check compares the same DOM positions.
            if(!current&&n.childNodes.length===1&&is(n.firstChild,'p')&&n.firstChild.childNodes.length===1&&is(n.firstChild.firstChild,'br')){
              range.setStart(n.firstChild,0);range.collapse(true);
            }else if(!literal)range.selectNodeContents(n);
            if(append)range.collapse(false);
          }
          const selection=doc.defaultView.getSelection();
          if(!selection)return error('invalid_control');
          if(op==='focused'){
            selection.removeAllRanges();selection.addRange(range);
          }
          if(active(doc)!==editor||!sameSelection(selection,range)||!sameFlow(entry.flow,plainFlow(n,false,entry.flow.extended))||
             patch&&selection.toString()!==current.slice(start,end))return error('control_changed');
        }else{
          if(op==='focused')n.setSelectionRange(start,end);
          if(n.selectionStart!==start||n.selectionEnd!==end)return error('control_changed');
        }
        if(op==='ready'&&typeof args.paste==='string'){
          // Only the approved plain text is visible to page handlers. A
          // canceled event disables default insertion, even on an empty field.
          const data=new DataTransfer();
          data.setData('text/plain',args.paste);
          const accepted=n.dispatchEvent(new ClipboardEvent('paste',{
            clipboardData:data,bubbles:true,composed:true,cancelable:true}));
          return {accepted};
        }
      }
    }
    if(op==='scroll'&&entry.role==='Document'){
      const points=[[.5,.5],[.88,.5],[.12,.5],[.5,.75],[.25,.25],[.75,.25],[.95,.15],[.05,.85]];
      const clip=frames.get(doc)?.clip??rootBounds;
      p=points.map(([x,y])=>({x:Math.floor(clip.left+(clip.right-clip.left)*x),
        y:Math.floor(clip.top+(clip.bottom-clip.top)*y)})).find(pt=>{
        const hit=at(pt.x,pt.y,doc);
        return hit&&!offsets(hit).some(([a])=>a.ownerDocument===doc&&a!==doc.scrollingElement&&scrollable(a,args.axis==='x'));
      });
      if(!p)return error('invalid_coordinates');
    }
  }else p={x:args.x,y:args.y};
  const target=at(p.x,p.y,doc);
  if(!target)return error('invalid_coordinates');
  if(op==='double_start')state.doubleTarget=target;
  if(op==='double_end'&&state.doubleTarget!==target)return error('control_changed');
  if(op==='scroll'){
    if(entry?.role==='Edit'&&(!entry.area||!areaEditor(entry.node)))return error('invalid_control');
    if(entry?.area||entry&&['List','Document'].includes(entry.role)){
      if(entry.extent!==undefined&&entry.extent!==extentOf(entry.node,entry.role))return error('control_changed');
      const toward=args.axis==='x'?(args.direction<0?'left':'right'):(args.direction<0?'up':'down');
      if(!directions(entry.node,entry.role).includes(toward))return error('web_at_limit');
    }
    state.scrollFrame=frames.get(doc);
    state.scroll=offsets(target).filter(([a])=>a.ownerDocument===doc);
    if(entry?.role==='List'||entry?.area){
      const horizontal=args.axis==='x';
      const first=state.scroll.find(([n])=>scrollable(n,horizontal));
      if(first?.[0]!==entry.node)return error('invalid_coordinates');
      state.scroll=[first];
    }else if(entry?.role==='Document')state.scroll=state.scroll.filter(([n])=>n===doc.scrollingElement);
  }
  return p;
}
