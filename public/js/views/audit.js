import { get } from '../api.js';
import { html, raw, $, $$, table, dateTime, modal } from '../ui.js';

const GROUPS = [['', 'Të gjitha'], ['auth', 'Hyrje/dalje'], ['order', 'Porositë'], ['payment', 'Pagesat & rimbursimet'], ['product', 'Produktet & çmimet'], ['inventory', 'Inventari'],
  ['stock_request', 'Kërkesat e mallit'], ['register', 'Arka'], ['expense', 'Shpenzimet'], ['employee', 'Punonjësit'], ['role', 'Lejet'], ['settings', 'Cilësimet'], ['table', 'Tavolinat'], ['system', 'Sistemi']];
const f = { action: '', user_id: '', from: '', to: '', offset: 0 };

export async function render(el) {
  const emps = await get('/employees').catch(() => []);
  const draw = async () => {
    const qs = new URLSearchParams(Object.entries({ ...f, limit: 100 }).filter(([, v]) => v !== '' && v != null)).toString();
    const d = await get(`/audit?${qs}`);
    el.innerHTML = html`<div class="vhead"><h1>Regjistri i auditit</h1><span class="mut small">${d.total} regjistrime · i pandryshueshëm</span></div>
      <div class="row" style="margin-bottom:14px">
        <select id="fa" style="max-width:220px">${GROUPS.map(([k, t]) => html`<option value="${k}" ${f.action === k ? raw('selected') : ''}>${t}</option>`)}</select>
        <select id="fu" style="max-width:220px"><option value="">Të gjithë përdoruesit</option>${emps.map(e => html`<option value="${e.id}" ${String(f.user_id) === String(e.id) ? raw('selected') : ''}>${e.full_name || e.username}</option>`)}</select>
        <input type="date" id="ff" value="${f.from}" style="max-width:170px"><input type="date" id="ft" value="${f.to}" style="max-width:170px"></div>
      <div class="card flat">${table([
        { h: 'Koha', r: a => dateTime(a.created_at) }, { h: 'Përdoruesi', r: a => a.user_name || html`<span class="mut">sistemi</span>` },
        { h: 'Veprimi', r: a => html`<code>${a.action}</code>` }, { h: 'Objekti', r: a => a.entity ? `${a.entity} #${a.entity_id ?? ''}` : '' },
        { h: 'Arsyeja', r: a => a.reason || '' }, { h: 'IP', r: a => html`<span class="mut small">${a.ip || ''}</span>` },
        { h: '', cls: 'act', r: a => a.old_value || a.new_value ? html`<button class="btn sm" data-d="${a.id}">Detaje</button>` : '' },
      ], d.rows, { empty: 'Asnjë regjistrim.' })}</div>
      <div class="row" style="margin-top:14px"><button class="btn" id="prev" ${f.offset ? '' : raw('disabled')}>← Më të rejat</button><span class="mut small">${f.offset + 1}–${Math.min(f.offset + 100, d.total)} nga ${d.total}</span><button class="btn" id="next" ${f.offset + 100 < d.total ? '' : raw('disabled')}>Më të vjetrat →</button></div>`;
    const upd = () => { Object.assign(f, { action: $('#fa', el).value, user_id: $('#fu', el).value, from: $('#ff', el).value, to: $('#ft', el).value, offset: 0 }); draw(); };
    ['#fa', '#fu', '#ff', '#ft'].forEach(s => $(s, el).addEventListener('change', upd));
    $('#prev', el).addEventListener('click', () => { f.offset = Math.max(0, f.offset - 100); draw(); });
    $('#next', el).addEventListener('click', () => { f.offset += 100; draw(); });
    $$('[data-d]', el).forEach(b => b.addEventListener('click', () => {
      const a = d.rows.find(x => x.id === +b.dataset.d);
      modal({ title: a.action, wide: true, body: html`<p class="mut" style="margin:0">${dateTime(a.created_at)} · ${a.user_name || 'sistemi'}${a.reason ? ` · Arsyeja: ${a.reason}` : ''}</p>
        <div class="grid2"><div><h4>Vlera e mëparshme</h4><pre class="json">${a.old_value ? JSON.stringify(a.old_value, null, 2) : '—'}</pre></div><div><h4>Vlera e re</h4><pre class="json">${a.new_value ? JSON.stringify(a.new_value, null, 2) : '—'}</pre></div></div>` });
    }));
  };
  await draw();
}
