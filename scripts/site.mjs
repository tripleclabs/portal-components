import { highlight } from './syntax.mjs';
import { build as bundleJS } from 'esbuild';
import { readFile, writeFile, readdir, mkdir, rm, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, loadCatalogue, readComponent } from './catalogue.mjs';
export const digest = value => createHash('sha256').update(value).digest('hex');
export const html = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
export async function inputFiles(base = root) {
  const inputs = {};
  async function visit(relative) {
    const entries = await readdir(path.join(base,relative),{withFileTypes:true});
    for (const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
      const name = `${relative}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error(`Symlink not allowed: ${name}`);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) inputs[name] = digest(await readFile(path.join(base,name)));
    }
  }
  inputs['catalogue.json'] = digest(await readFile(path.join(base,'catalogue.json')));
  for (const folder of ['components','examples','styles']) await visit(folder);
  return Object.fromEntries(Object.entries(inputs).sort(([a],[b])=>a.localeCompare(b)));
}
export async function verifyRendered(catalogue,base=root) {
  const manifest = JSON.parse(await readFile(path.join(base,'rendered/manifest.json'),'utf8').catch(()=>{throw new Error('Missing actual-renderer manifest; run scripts/render-portal-components.py --authored --write first.')}));
  if (manifest.contractVersion !== catalogue.contractVersion || manifest.libraryVersion !== catalogue.version || !manifest.rendererRevision) throw new Error('Renderer/library compatibility mismatch');
  const actual = await inputFiles(base);
  const expected = Object.fromEntries(Object.entries(manifest.inputFiles??{}).sort(([a],[b])=>a.localeCompare(b)));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Render inputs changed; regenerate examples with scripts/render-portal-components.py --authored --write.');
  if (JSON.stringify(Object.keys(manifest.examples??{}).sort()) !== JSON.stringify([...catalogue.components,...(catalogue.layouts??[])].map(c=>c.name).sort())) throw new Error('Rendered example inventory differs from catalogue');
  for (const item of [...catalogue.components,...(catalogue.layouts??[])]) {
    const entry = manifest.examples[item.name];
    if (entry.sourceSha256 !== actual[item.example] || entry.htmlSha256 !== digest(await readFile(path.join(base,item.rendered)))) throw new Error(`Render integrity mismatch: ${item.name}`);
  }
  return manifest;
}
function nav(catalogue, prefix, active) {
  const groups=new Map();
  for(const component of catalogue.components) {
    if(!groups.has(component.category))groups.set(component.category,[]);
    groups.get(component.category).push(component);
  }
  return `<h2>Page examples</h2><a href="${prefix}layouts.html"${active==='layouts'?' aria-current="page"':''}>All examples</a>`+(catalogue.layouts??[]).map(l=>`<a href="${prefix}layouts/${l.name}.html"${active===l.name?' aria-current="page"':''}>${html(l.title)}</a>`).join('')+[...groups].map(([category,components])=>`<h2>${html(category)}</h2>`+components.map(c=>
    `<a href="${prefix}reference/${c.name}.html"${active===c.name?' aria-current="page"':''}>${html(c.name)}</a>`
  ).join('')).join('');
}
function shell(catalogue,title,body,active='',prefix=active?'../':'') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Ownable DataXML components for server-rendered portals: usage, contracts, themes and live examples."><title>${html(title)} · CoCoCo Portal Components</title><link rel="stylesheet" href="${prefix}styles/tokens.css"><link rel="stylesheet" href="${prefix}brand/fonts.css"><link rel="stylesheet" href="${prefix}assets/site.css"><link rel="stylesheet" href="${prefix}assets/brand.css"><script src="${prefix}assets/site.js" defer></script></head><body><a class="skip" href="#main">Skip to content</a><header class="topbar"><a class="brand" href="${prefix}index.html"><img src="${prefix}brand/cococo-logo.svg" width="160" height="18" alt="CoCoCo"><span class="brand-sub">Portal components</span></a><div class="top-links"><a href="${prefix}layouts.html" class="examples-link">Examples</a><a href="${prefix}theme.html" class="theme-link">Build a theme</a><button type="button" class="mobile-menu" aria-controls="component-navigation" aria-expanded="false">Components</button><a href="${prefix}LLM.md">For agents ↗</a><a href="${prefix}catalogue.generated.json">Catalogue ↗</a><span class="version">v${html(catalogue.version)}</span></div></header><div class="layout"><aside id="component-navigation" class="sidebar" aria-label="Library navigation"><a class="builder-nav" href="${prefix}theme.html">Build a theme →</a><label for="filter">Find a component or page</label><input id="filter" type="search" placeholder="Search the library…" autocomplete="off"><nav>${nav(catalogue,prefix,active)}</nav><p class="sidebar-note">DataXML presentation.<br>Lua on the server.<br>Your source to own.</p></aside><main id="main">${body}<footer class="page-footer">Components &amp; code MIT licensed · Built with actual Portal renderer output · <a href="${prefix}llms-full.txt">Complete LLM reference</a><span class="brand-credit"><a href="https://www.wearecococo.com/">CoCoCo</a> · <a href="${prefix}brand/NOTICE.md">Brand &amp; font credits</a></span></footer></main></div></body></html>`;
}
// Neutral/Editorial/Studio × light/dark; the order matches the theme picker.
export const themeNames=['neutral-light','neutral-dark','editorial-light','editorial-dark','studio-light','studio-dark'];
const themeLabel=name=>{const i=name.lastIndexOf('-'),preset=name.slice(0,i),mode=name.slice(i+1);return `${preset[0].toUpperCase()+preset.slice(1)} ${mode}`;};
const themeOptions='<option value="system">System</option>'+themeNames.map(name=>`<option value="${name}">${themeLabel(name)}</option>`).join('')+'<option value="custom">My theme</option>';
// Resolve each preset × mode the way the cascade does: Neutral light, Neutral dark, preset light, preset dark.
export function themePalettes(css) {
  const blocks=new Map();
  for(const [,selector,body] of css.matchAll(/^(\.portal-theme(?::where\((?:\[data-(?:preset|theme)="[a-z0-9-]+"\])+\))?)\s*\{([^}]*)\}/gm)) {
    const key=`${selector.match(/\[data-preset="([a-z0-9-]+)"\]/)?.[1]??'neutral'}-${selector.match(/\[data-theme="([a-z0-9-]+)"\]/)?.[1]??'light'}`;
    blocks.set(key,Object.fromEntries([...body.matchAll(/(--portal-[a-z0-9-]+):\s*([^;]+);/g)].map(([,name,value])=>[name,value.trim()])));
  }
  return Object.fromEntries(themeNames.map(name=>{
    const i=name.lastIndexOf('-'),preset=name.slice(0,i),mode=name.slice(i+1);
    const order=['neutral-light',...(mode==='dark'?['neutral-dark']:[]),...(preset==='neutral'?[]:[`${preset}-light`,...(mode==='dark'?[`${preset}-dark`]:[])])];
    return [name,Object.assign({},...order.map(key=>blocks.get(key)??{}))];
  }));
}
function propsTable(c) {
  const entries=Object.entries(c.definition.props);
  return entries.length?`<div class="table-scroll"><table><thead><tr><th>Prop</th><th>Type</th><th>Default</th><th>Values</th></tr></thead><tbody>${entries.map(([name,p])=>`<tr><th scope="row"><code>${html(name)}</code></th><td>${html(p.type)}${p.nullable?' / null':''}</td><td>${p.required?'<span class="required">required</span>':Object.hasOwn(p,'default')?`<code>${html(JSON.stringify(p.default))}</code>`:'omitted'}</td><td>${p.enum?p.enum.map(v=>`<code>${html(v)}</code>`).join(' '):'—'}</td></tr>`).join('')}</tbody></table></div>`:'<p>This component has no props.</p>';
}
export async function build() {
  const catalogue=await loadCatalogue(); const manifest=await verifyRendered(catalogue);
  const out=path.join(root,'site'); await rm(out,{recursive:true,force:true});
  for(const dir of ['reference','layouts','rendered','styles','assets'])await mkdir(path.join(out,dir),{recursive:true});
  for(const dir of ['styles','rendered','docs','examples','brand','fonts'])await cp(path.join(root,dir),path.join(out,dir),{recursive:true});
  // The library names fonts by the versioned Portal host route
  // (/_portal/fonts/<version>/); the static site serves them from its flat fonts/.
  for(const file of await readdir(path.join(out,'styles')))await writeFile(path.join(out,'styles',file),(await readFile(path.join(out,'styles',file),'utf8')).replace(/url\("\/_portal\/fonts\/(?:[^/"]+\/)?/g,'url("../fonts/'));
  await cp(path.join(root,'components'),path.join(out,'components'),{recursive:true});
  for(const file of ['catalogue.json','LLM.md','llms.txt','llms-full.txt','catalogue.generated.json','LICENSE'])await cp(path.join(root,file),path.join(out,file));
  await cp(path.join(root,'scripts/brand.css'),path.join(out,'assets/brand.css'));
  const cards=catalogue.components.map(c=>`<a class="component-card" href="reference/${c.name}.html"><span class="category">${html(c.category)}</span><h3>${html(c.name)} <span aria-hidden="true">↗</span></h3><p>${html(c.description)}</p></a>`).join('');
  const overview=`<section class="hero"><p class="eyebrow">THE PORTAL BUILDING BLOCKS</p><h1>Make it yours.<br><em>Keep it simple.</em></h1><p class="lead">Semantic HTML foundations, readable DataXML, and a theme that belongs to you. Use the bundled components. Copy one when you need more control.</p><div class="hero-actions"><a class="primary-link" href="reference/button.html">Explore components <span aria-hidden="true">→</span></a><a href="docs/authoring.md">Read the authoring guide</a></div><div class="facts"><span><strong>${catalogue.components.length}</strong> native building blocks</span><span><strong>3</strong> theme presets</span><span><strong>0</strong> frontend frameworks</span></div></section><section aria-labelledby="components-heading"><div class="section-heading"><h2 id="components-heading">A useful foundation.</h2><span>Composition over complexity</span></div><div class="card-grid">${cards}</div></section><section class="examples-callout"><p class="eyebrow">SEE THE BIGGER PICTURE</p><h2>From building blocks to complete pages.</h2><p>Explore a sign-in page, a print catalogue, order tracking and a guided order request.</p><a class="primary-link" href="layouts.html">Explore page examples →</a></section><section class="principles"><h2>Readable by people.<br>Reliable for agents.</h2><p>Every example is compiled by the real Swift Portal renderer. The same contracts generate this reference and the machine-readable catalogue—so a copyable example is more than a pretty mockup.</p><a href="llms-full.txt">Open the complete LLM reference →</a><p class="build-note">Renderer: <code>${html(manifest.rendererRevision)}</code></p></section>`;
  await writeFile(path.join(out,'index.html'),shell(catalogue,'Ownable server-rendered UI',overview));
  const sources=new Map(await Promise.all(catalogue.components.map(async c=>[c.name,await readComponent(c.name).then(component=>component.source)])));
  for(const c of catalogue.components) {
    const slots=Object.entries(c.definition.slots).map(([name,s])=>`<li><code>${html(name)}</code> <span>${s.required?'required':'optional'}</span></li>`).join('');
    const body=`<header class="component-heading"><p class="eyebrow">${html(c.category)}</p><h1>${html(c.name)}</h1><p class="lead">${html(c.description)}</p>${c.security==='privileged'?'<p class="security-note"><span class="security-badge">Privileged</span> Its server code runs with the visitor’s Portal access when they use it, and calls your site’s own Lua. Read it before you ship it.</p>':''}<a class="source-link" href="../${c.source}" download="${c.name}.portal">Own the source ↗</a></header><section class="example-panel" aria-label="Rendered example"><div class="example-toolbar"><span><span class="live-dot" aria-hidden="true"></span> Actual renderer output</span><label>Theme <select data-theme-select>${themeOptions}</select></label></div><iframe title="${html(c.name)} component example" src="../${c.rendered}" loading="lazy" data-example></iframe><p class="example-notice">Static demonstration. Controls are native; no business actions or orders are submitted${sources.get(c.name).includes('<server')?'; its event buttons stay disabled outside a Portal':''}.</p></section><section class="usage"><div class="section-heading"><h2>Usage</h2><button type="button" data-copy="usage-source">Copy source</button></div><p class="usage-note">Paste into a page template, where the <code>ui:</code> and <code>t:</code> prefixes are implicit: write no <code>xmlns</code> declarations.</p><pre tabindex="0"><code id="usage-source" class="hljs language-xml">${highlight(c.usage.trim(),'xml')}</code></pre><p class="copy-status" role="status" aria-live="polite"></p></section><details class="source-details"><summary>Component source</summary><p>The whole component in one file: its props, template, style${sources.get(c.name).includes('<server')?' and server code':''}.</p><pre tabindex="0"><code class="hljs language-xml">${highlight(sources.get(c.name).trim(),'xml')}</code></pre></details><section><h2>Props</h2>${propsTable(c)}</section><section><h2>Slots</h2>${slots?`<ul class="slot-list">${slots}</ul>`:'<p>No slots. Configure this component through its props.</p>'}</section><section class="a11y-note"><h2>Accessibility &amp; limits</h2><p>${html(c.accessibility)}</p></section><section><h2>Make it yours</h2><p>Override inherited <code>--portal-*</code> styling tokens, or copy <code>${html(c.name)}.portal</code> into your site as a component part of the same name (the Portal studio’s “Copy to site”, or import the file): its markup, props and style come with it. The site’s own component wins over the bundled default.</p><a href="../docs/themes.md">Theme guide →</a></section>`;
    await writeFile(path.join(out,'reference',c.name+'.html'),shell(catalogue,c.name,body,c.name));
  }
  const layoutCards=(catalogue.layouts??[]).map(l=>`<a class="layout-card" href="layouts/${l.name}.html"><div class="layout-card-art ${l.name}" aria-hidden="true"><span>${html(l.title)}</span><div class="mini-layout"><i></i><i></i><i></i><i></i></div></div><div><p class="eyebrow">PAGE RECIPE</p><h2>${html(l.title)} <span aria-hidden="true">↗</span></h2><p>${html(l.description)}</p></div></a>`).join('');
  const layoutsIntro=`<header class="component-heading"><p class="eyebrow">PUT THE PIECES TOGETHER</p><h1>A page is worth<br>a thousand props.</h1><p class="lead">Four complete compositions, built from the same components. Explore the layout, try your theme, and take the source as a starting point.</p><p>Responsive DataXML recipes with fictional content. Business actions are deliberately disabled; these are examples, not connected starter portals.</p></header><div class="layout-card-grid">${layoutCards}</div><section class="principles"><h2>Your theme. Every page.</h2><p>Each example inherits the same colour, typography, border and shadow tokens as the component library. Build a theme, apply it to the site, then come back to see a complete composition in your brand.</p><a href="theme.html">Build your theme →</a></section>`;
  await writeFile(path.join(out,'layouts.html'),shell(catalogue,'Page examples',layoutsIntro,'layouts',''));
  const layoutCSS=await readFile(path.join(root,'styles/layouts.css'),'utf8');
  for(const l of catalogue.layouts??[]) {
    const body=`<header class="component-heading"><p class="eyebrow">PAGE EXAMPLE</p><h1>${html(l.title)}</h1><p class="lead">${html(l.description)}</p><a class="source-link" href="../${l.example}" download>Download DataXML ↗</a> <a class="source-link" href="../styles/layouts.css" download>Download layout CSS ↗</a></header><section class="example-panel layout-example" aria-label="Rendered page example"><div class="example-toolbar"><span><span class="live-dot" aria-hidden="true"></span> Actual renderer output</span><label>Theme <select data-theme-select>${themeOptions}</select></label></div><div class="layout-preview-controls"><span>Preview width</span><button type="button" data-preview-width="full" aria-pressed="true">Responsive</button><button type="button" data-preview-width="390" aria-pressed="false">Mobile</button></div><div class="layout-preview-stage"><iframe title="${html(l.title)} page example" src="../${l.rendered}" data-example data-layout-example></iframe></div><p class="example-notice">Static layout with fictional data. Business actions are disabled.</p></section><section class="recipe-integration"><h2>Connect this to your portal</h2><p>${html(l.integration)}</p><p>Copy the DataXML into a page template. The layout CSS is part of the host’s bundled stylesheet, so a Portal page needs nothing else. Keep the <code>portal-theme portal-layout</code> wrapper. Native controls demonstrate composition; protected forms, handlers and authentication belong to your portal.</p><p>Built with: ${l.components.map(name=>`<a href="../reference/${name}.html">${html(name)}</a>`).join(', ')}.</p></section><section class="usage"><div class="section-heading"><h2>DataXML source</h2><button type="button" data-copy="usage-source">Copy source</button></div><pre tabindex="0"><code id="usage-source" class="hljs language-xml">${highlight(l.usage.trim(),'xml')}</code></pre><p class="copy-status" role="status" aria-live="polite"></p></section><details class="source-details"><summary>Shared layout CSS</summary><p>One stylesheet supports all four recipes. The Portal host bundles it; copy the relevant selectors only when you serve the library yourself.</p><button type="button" data-copy="layout-css-source">Copy CSS</button><pre tabindex="0"><code id="layout-css-source" class="hljs language-css">${highlight(layoutCSS.trim(),'css')}</code></pre><p class="copy-status" role="status" aria-live="polite"></p></details><p><a href="../layouts.html">← All page examples</a></p>`;
    await writeFile(path.join(out,'layouts',l.name+'.html'),shell(catalogue,l.title+' example',body,l.name));
  }
  const generated=JSON.parse(await readFile(path.join(root,'catalogue.generated.json'),'utf8'));
  const themeCSS=await readFile(path.join(root,'styles/tokens.css'),'utf8');
  await writeFile(path.join(out,'assets/theme-palettes.json'),JSON.stringify(themePalettes(themeCSS)));

  const groups=new Map();
  for(const token of generated.tokens) {
    const name=token.name;
    const group=token.tier==='knob'?'Knobs':/^#/.test(token.default)?'Colours':/shadow/.test(name)?'Shadows':'Type, layout and motion';
    if(!groups.has(group))groups.set(group,[]);groups.get(group).push(token);
  }
  const fields=[...groups].map(([group,tokens],index)=>`<details class="token-group"${index===0?' open':''}><summary>${html(group)} <span>${tokens.length}</span></summary>${tokens.map(t=>`<div class="token-field"><label for="${html(t.name)}">${html(t.name.replace('--portal-','').replaceAll('-',' '))}</label><code>${html(t.name)}</code><input id="${html(t.name)}" data-token="${html(t.name)}" placeholder="${html(t.default)}" aria-describedby="${html(t.name)}-error" autocomplete="off" spellcheck="false"><p id="${html(t.name)}-error" class="token-error" hidden>Enter a valid CSS value for this token.</p></div>`).join('')}</details>`).join('');
  const previews=['button','card','field','badge','alert','disclosure'].map((name,index)=>`<section class="example-panel" data-preview-panel="${name}"${index?' hidden':''}><h3>${html(name)}</h3><iframe title="${html(name)} theme preview" src="rendered/${name}.html" data-example data-builder-preview></iframe></section>`).join('');
  const builder=`<header class="component-heading"><p class="eyebrow">Make it yours</p><h1>Build a theme</h1><p class="lead">Start from a preset, set your brand and tune the tokens against real components. Apply your theme to explore the entire showcase, then copy the CSS into your portal.</p><p class="theme-notice">Saved only in this browser. Custom colours can reduce contrast; check your finished design before publishing.</p></header><noscript><p>The theme editor needs JavaScript. Component examples and navigation remain available.</p></noscript><div class="builder-toolbar"><label for="theme-base">Starting preset <select id="theme-base">${themeNames.map(name=>`<option value="${name}">${themeLabel(name)}</option>`).join('')}</select></label><button type="button" id="apply-theme" disabled>Apply to site</button><button type="button" id="reset-editor">Reset editor</button><button type="button" id="reset-site-theme">Reset site theme</button></div><p id="theme-status" role="status" aria-live="polite"></p><div class="theme-builder"><form id="theme-editor" novalidate>${fields}</form><div class="builder-previews" aria-label="Live theme previews"><label class="preview-picker" for="preview-component">Preview component <select id="preview-component">${['button','card','field','badge','alert','disclosure'].map(name=>`<option value="${name}">${name}</option>`).join('')}</select></label>${previews}</div></div><section class="usage"><div class="section-heading"><h2>Your theme CSS</h2><button type="button" data-copy="theme-css">Copy CSS</button></div><p>Use <code>class="portal-theme my-theme"</code> and place this CSS after the bundled styles. The export includes your starting palette as well as overrides.</p><pre tabindex="0"><code id="theme-css" class="hljs language-css"></code></pre><p class="copy-status" role="status" aria-live="polite"></p></section>`;
  await writeFile(path.join(out,'theme.html'),shell(catalogue,'Build a theme',builder,'',''));
  await cp(path.join(root,'scripts/site.css'),path.join(out,'assets/site.css'));
  await bundleJS({entryPoints:[path.join(root,'scripts/site-browser.js')],outfile:path.join(out,'assets/site.js'),bundle:true,format:'iife',target:'es2022',minify:true,legalComments:'inline'});
  await writeFile(path.join(out,'.nojekyll'),'');
  console.log(`Built ${catalogue.components.length} component pages and ${catalogue.layouts?.length??0} layout recipes from verified Swift output.`);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await build();
