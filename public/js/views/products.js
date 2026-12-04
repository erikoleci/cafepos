import { get, post, patch, del } from '../api.js';
import { html, raw, $, $$, icon, toast, modal, money, qty, table, formData, imageToDataUrl, confirmDialog } from '../ui.js';

let S = { products: [], cats: [], items: [], units: [], search: '', cat: 0 };

export async function render(el) {
  const load = async () => {
    [S.products, S.cats, S.items, S.units] = await Promise.all([get('/products?all=1'), get('/categories'), get('/inventory').then(r => r.items), get('/units')]);
    draw();
  };
  const draw = () => {
    const q = S.search.toLowerCase();
    const list = S.products.filter(p => (!S.cat || p.category_id === S.cat) && (!q || p.name.toLowerCase().includes(q)));
    el.innerHTML = html`<div class="vhead"><h1>Produktet & menuja</h1><button class="btn" id="cats">Kategoritë</button><button class="btn pri" id="add">${icon('plus')} Produkt i ri</button></div>
      <div class="row" style="margin-bottom:14px"><input id="q" placeholder="Kërko produkt…" value="${S.search}" style="max-width:320px">
        <select id="cf" style="max-width:240px"><option value="0">Të gjitha kategoritë</option>${S.cats.map(c => html`<option value="${c.id}" ${c.id === S.cat ? raw('selected') : ''}>${c.name}</option>`)}</select>
        <span class="mut small">${list.length} produkte</span></div>
      <div class="card flat">${table([
        { h: '', r: p => p.image ? html`<img class="thumb" src="${p.image}" alt="">` : html`<span class="thumb">${p.name[0]}</span>` },
        { h: 'Produkti', r: p => html`<b>${p.name}</b><div class="mut small">${p.category}</div>` },
        { h: 'Çmimi', cls: 'num', r: p => html`<b>${money(p.price)}</b>` },
        { h: 'Stoku', r: p => p.track_stock ? (p.recipe.length ? html`${p.recipe.map(r => html`<div class="small">${qty(r.quantity)} ${r.unit} ${r.name} <span class="${r.stock <= 0 ? 'neg' : 'mut'}">(ka ${qty(r.stock)})</span></div>`)}` : html`<span class="tag warn">Pa recetë</span>`) : html`<span class="mut small">Nuk ndiqet</span>` },
        { h: 'Statusi', r: p => html`${p.active ? '' : html`<span class="tag">Fshehur</span> `}${p.available ? html`<span class="tag ok">Në dispozicion</span>` : html`<span class="tag bad">Mbaroi</span>`}` },
        { h: '', cls: 'act', r: p => html`<button class="btn sm" data-av="${p.id}">${p.available ? 'Shëno “mbaroi”' : 'Rikthe'}</button><button class="btn sm icon" data-e="${p.id}" aria-label="Ndrysho">${icon('edit')}</button>` },
      ], list, { empty: 'Asnjë produkt.' })}</div>`;
    const qi = $('#q', el); qi.addEventListener('input', () => { S.search = qi.value; const p = qi.selectionStart; draw(); const n = $('#q', el); n.focus(); n.setSelectionRange(p, p); });
    $('#cf', el).addEventListener('change', e => { S.cat = +e.target.value; draw(); });
    $('#add', el).addEventListener('click', () => edit(null));
    $('#cats', el).addEventListener('click', catsModal);
    $$('[data-e]', el).forEach(b => b.addEventListener('click', () => edit(S.products.find(p => p.id === +b.dataset.e))));
    $$('[data-av]', el).forEach(b => b.addEventListener('click', async () => {
      const p = S.products.find(x => x.id === +b.dataset.av);
      try { await patch(`/products/${p.id}`, { available: !p.available }); toast(`${p.name}: ${p.available ? 'shënuar si i mbaruar' : 'në dispozicion'}.`, 'ok'); load(); } catch (e) { toast(e.message, 'bad'); }
    }));
  };

  function edit(p) {
    let image = p?.image || null, imageChanged = false;
    let recipe = (p?.recipe || []).map(r => ({ item_id: r.item_id, quantity: r.quantity }));
    const sameItem = () => { const n = ($('[name=name]', m.el)?.value || p?.name || '').trim().toLowerCase(); return n && S.items.find(x => x.active && x.name.trim().toLowerCase() === n); };
    // kafe/makiato/kapuçino: 1 pako kafe = 100 kafe, 1 pako qumësht = 30 makiato ose 20 kapuçino
    const coffeeDefault = () => {
      const n = ($('[name=name]', m.el)?.value || '').trim().toLowerCase().replace(/ç/g, 'c').replace(/ë/g, 'e');
      const it = nm => S.items.find(x => x.active && x.unit === 'pako' && x.name === nm);
      let r = null;
      if (/(kapu|cappu)/.test(n)) r = [['Kafe', 0.01], ['Qumësht', 0.05]];
      else if (/(makiat|macchiat)/.test(n)) r = [['Kafe', 0.01], ['Qumësht', 0.033]];
      else if (/^(kafe|espres|ekspres)/.test(n) && !/(turke|frap|ftohte|freddo|ice|late|latte)/.test(n)) r = /qumesht/.test(n) ? [['Kafe', 0.01], ['Qumësht', 0.033]] : [['Kafe', 0.01]];
      if (!r || r.some(([nm]) => !it(nm))) return null;
      return r.map(([nm, q]) => ({ item_id: it(nm).id, quantity: q }));
    };
    const recipeHtml = () => html`${recipe.map((r, i) => html`<div class="row"><select data-ri="${i}" style="flex:2">${S.items.filter(x => x.active).map(x => html`<option value="${x.id}" ${x.id === r.item_id ? raw('selected') : ''}>${x.name} (${x.unit_name})</option>`)}</select>
      <input data-rq="${i}" type="number" step="any" min="0.001" value="${r.quantity}" style="flex:1"><button class="btn sm icon" data-rx="${i}" aria-label="Hiq">${icon('x')}</button></div>`)}
      <div class="row"><button class="btn sm" id="radd">${icon('plus')} Përbërës</button><button class="btn sm" id="rnew">Krijo artikull 1:1 (shishe/kanaçe)</button></div>`;
    const m = modal({ title: p ? `Ndrysho: ${p.name}` : 'Produkt i ri', wide: true, body: html`
      <div class="grid2"><label class="f">Emri<input name="name" value="${p?.name || ''}" maxlength="80" required></label>
        <label class="f">Çmimi (${'L'})<input name="price" type="number" min="0" step="any" inputmode="decimal" value="${p?.price ?? ''}"></label></div>
      <div class="grid2"><label class="f">Kategoria<select name="category_id">${S.cats.map(c => html`<option value="${c.id}" ${c.id === (p?.category_id || S.cat) ? raw('selected') : ''}>${c.name}</option>`)}</select></label>
        <label class="f">Renditja<input name="sort" type="number" value="${p?.sort ?? 0}"></label></div>
      <div class="drop">${image ? html`<img id="pimg" src="${image}" alt="">` : html`<span class="thumb" id="pimg">Foto</span>`}<div class="col" style="gap:6px"><input type="file" id="pfile" accept="image/png,image/jpeg,image/webp"><button class="btn sm ${image ? '' : 'hide'}" id="prm">Hiq foton</button></div></div>
      <div class="row"><label class="check"><input type="checkbox" name="active" ${p?.active ?? true ? raw('checked') : ''}> Shfaqet në menu</label>
        <label class="check"><input type="checkbox" name="available" ${p?.available ?? true ? raw('checked') : ''}> Në dispozicion</label>
        <label class="check"><input type="checkbox" name="track_stock" ${p?.track_stock ? raw('checked') : ''}> Zbrit nga inventari kur shitet</label></div>
      <div id="rbox" class="col ${p?.track_stock ? '' : 'hide'}"><h4>Receta / përbërësit për 1 copë</h4><div class="col" id="rlist">${recipeHtml()}</div></div>`,
    actions: [...(p ? [{ label: 'Hiqe produktin', cls: 'bad', onClick: async () => {
      if (!(await confirmDialog(`Ta heq "${p.name}" nga menuja? Shitjet e mëparshme mbeten në raporte.`, { danger: true, label: 'Hiqe' }))) return false;
      const r = await del(`/products/${p.id}`); toast(r.archived ? 'U hoq nga menuja (historia e shitjeve mbetet).' : 'Produkti u fshi.', 'ok'); load();
    } }] : []), { label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => {
      const f = formData(m.el);
      if (!f.name) { toast('Shkruani emrin.', 'warn'); return false; }
      if (!(f.price >= 0)) { toast('Shkruani çmimin.', 'warn'); return false; }
      if (f.track_stock && !recipe.some(r => r.item_id && r.quantity > 0)) recipe = coffeeDefault() || (sameItem() ? [{ item_id: sameItem().id, quantity: 1 }] : recipe);
      const body = { name: f.name, price: f.price, category_id: +f.category_id, sort: f.sort || 0, active: f.active, available: f.available, track_stock: f.track_stock, ...(imageChanged || !p ? { image: imageChanged ? image : null } : {}), recipe: recipe.filter(r => r.item_id && r.quantity > 0) };
      if (body.track_stock && !body.recipe.length) { toast('Shtoni të paktën një përbërës ose çaktivizoni ndjekjen e stokut.', 'warn'); return false; }
      if (p) await patch(`/products/${p.id}`, body); else await post('/products', body);
      toast('Produkti u ruajt.', 'ok'); load();
    } }] });
    const bindR = () => {
      $$('[data-ri]', m.el).forEach(s => s.addEventListener('change', () => { recipe[+s.dataset.ri].item_id = +s.value; }));
      $$('[data-rq]', m.el).forEach(s => s.addEventListener('input', () => { recipe[+s.dataset.rq].quantity = Number(s.value); }));
      $$('[data-rx]', m.el).forEach(b => b.addEventListener('click', () => { recipe.splice(+b.dataset.rx, 1); redrawR(); }));
      $('#radd', m.el).addEventListener('click', () => { recipe.push({ item_id: (!recipe.length && sameItem()?.id) || S.items.find(x => x.active)?.id, quantity: 1 }); redrawR(); });
      $('#rnew', m.el).addEventListener('click', async () => {
        const name = $('[name=name]', m.el).value.trim(); if (!name) return toast('Shkruani fillimisht emrin e produktit.', 'warn');
        const ex = S.items.find(x => x.name.toLowerCase() === name.toLowerCase());
        try {
          const it = ex || await post('/inventory', { name, unit: S.units.find(u => u.code === 'shishe') ? 'shishe' : S.units[0].code, min_qty: 12 });
          if (!ex) S.items = (await get('/inventory')).items;
          recipe = [{ item_id: it.id, quantity: 1 }]; redrawR(); toast(`Artikulli i inventarit “${name}” u lidh 1:1.`, 'ok');
        } catch (e) { toast(e.message, 'bad'); }
      });
    };
    const redrawR = () => { $('#rlist', m.el).innerHTML = recipeHtml().s; bindR(); };
    bindR();
    $('[name=track_stock]', m.el).addEventListener('change', e => {
      $('#rbox', m.el).classList.toggle('hide', !e.target.checked);
      if (e.target.checked && !recipe.length) {
        const d = coffeeDefault() || (sameItem() && [{ item_id: sameItem().id, quantity: 1 }]);
        if (d) { recipe = d; redrawR(); }
      }
    });
    $('#pfile', m.el).addEventListener('change', async e => {
      try { image = await imageToDataUrl(e.target.files[0]); imageChanged = true; $('#pimg', m.el).outerHTML = html`<img id="pimg" src="${image}" alt="">`.s; $('#prm', m.el).classList.remove('hide'); } catch (x) { toast(x.message, 'bad'); }
    });
    $('#prm', m.el).addEventListener('click', () => { image = null; imageChanged = true; $('#pimg', m.el).outerHTML = '<span class="thumb" id="pimg">Foto</span>'; $('#prm', m.el).classList.add('hide'); });
  }

  function catsModal() {
    const body = () => html`<div class="col">${S.cats.map(c => html`<div class="row"><input data-cn="${c.id}" value="${c.name}" style="flex:3"><input data-cs="${c.id}" type="number" value="${c.sort}" style="flex:1" title="Renditja">
      <label class="check"><input type="checkbox" data-ca="${c.id}" ${c.active ? raw('checked') : ''}> Aktive</label><span class="mut small">${c.products}</span>
      <button class="btn sm icon" data-cdel="${c.id}" aria-label="Hiq kategorinë">${icon('trash')}</button></div>`)}
      <div class="row"><input id="cnew" placeholder="Kategori e re" style="flex:1"><button class="btn" id="cadd">${icon('plus')} Shto</button></div></div>`;
    const m = modal({ title: 'Kategoritë', wide: true, body: body(), actions: [{ label: 'Mbyll' }, { label: 'Ruaj ndryshimet', cls: 'pri', onClick: async () => {
      for (const c of S.cats) {
        const n = { name: $(`[data-cn="${c.id}"]`, m.el).value.trim(), sort: +$(`[data-cs="${c.id}"]`, m.el).value || 0, active: $(`[data-ca="${c.id}"]`, m.el).checked };
        if (n.name !== c.name || n.sort !== c.sort || n.active !== c.active) await patch(`/categories/${c.id}`, n);
      }
      toast('Kategoritë u ruajtën.', 'ok'); load();
    } }] });
    $$('[data-cdel]', m.el).forEach(b => b.addEventListener('click', async () => {
      try { await del(`/categories/${b.dataset.cdel}`); S.cats = await get('/categories'); toast('Kategoria u hoq.', 'ok'); m.close(); load(); } catch (e) { toast(e.message, 'bad'); }
    }));
    $('#cadd', m.el).addEventListener('click', async () => {
      const v = $('#cnew', m.el).value.trim(); if (!v) return;
      try { await post('/categories', { name: v, sort: S.cats.length + 1 }); S.cats = await get('/categories'); $('.modal-b', m.el).innerHTML = body().s; catsModalRebind(); } catch (e) { toast(e.message, 'bad'); }
    });
    function catsModalRebind() { $('#cadd', m.el).addEventListener('click', async () => { const v = $('#cnew', m.el).value.trim(); if (!v) return; try { await post('/categories', { name: v, sort: S.cats.length + 1 }); S.cats = await get('/categories'); $('.modal-b', m.el).innerHTML = body().s; catsModalRebind(); } catch (e) { toast(e.message, 'bad'); } }); }
  }

  await load();
}
