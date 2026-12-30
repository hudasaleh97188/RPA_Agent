import crypto from 'node:crypto';
import type pg from 'pg';
import { appendAudit, withTx } from './audit.js';
import { appTimezone, localDate, zonedToUtc } from './tz.js';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const DAY = 864e5;

const specFor = (o: { url: string; login: string; steps: string[]; checks: string[]; dest: string }) => ({ start_url: o.url, login: o.login, steps: o.steps, checks: o.checks, destination: o.dest });

/** Loads sample data so a fresh console has something to show. Only runs on an empty database. */
export async function seed(pool: pg.Pool, now = new Date()): Promise<boolean> {
  if ((await pool.query('select 1 from users limit 1')).rowCount) return false;
  return withTx(pool, async (c) => {
    const mkUser = async (name: string, email: string, role: string) => (await c.query('insert into users (name,email,role) values ($1,$2,$3) returning id', [name, email, role])).rows[0].id as number;
    const mariam = await mkUser('Mariam K.', 'mariam@example.org', 'builder'), omar = await mkUser('Omar S.', 'omar@example.org', 'builder');
    const layla = await mkUser('Layla H.', 'layla@example.org', 'approver'), sara = await mkUser('Sara A.', 'sara@example.org', 'operator');
    await mkUser('Khalid R.', 'khalid@example.org', 'approver'); await mkUser('Dana M.', 'dana@example.org', 'auditor'); await mkUser('Admin', 'admin@example.org', 'admin');

    const tz = appTimezone();
    const at = (daysAgo: number, hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); const l = localDate(new Date(now.getTime() - daysAgo * DAY), tz); return zonedToUtc(l.y, l.m, l.d, h, m, tz); };
    const audit = (actor: string, eventType: string, rpaId: number, subject: string, detail: string, when: Date, payload: Record<string, unknown> = {}) => appendAudit(c, { actor, eventType, rpaId, subject, detail, payload, at: when });

    interface Def { name: string; site: string; dest: string; time: string; owner: number; spec: ReturnType<typeof specFor>; rows: number; outcome: (d: number) => 'r' | 'd' | 'f' | 'x'; paused?: boolean }
    const defs: Def[] = [
      { name: 'Import permits', site: 'Customs portal', dest: 'table:imp_permits', time: '06:00', owner: omar, rows: 640, outcome: (d) => (d < 3 ? 'f' : 'r'),
        spec: specFor({ url: 'https://customs.example/permits', login: 'stored credential “customs-ro”', steps: ['select combobox “Region” = GCC', 'click button “Apply filter”', 'extract table “Permits”'], checks: ['at least one row', 'Region equals GCC'], dest: 'table:imp_permits' }) },
      { name: 'Inspection results, daily', site: 'Inspection system', dest: 'table:insp_daily', time: '05:30', owner: mariam, rows: 2090, outcome: (d) => (d < 2 ? 'd' : 'r'),
        spec: specFor({ url: 'https://inspections.example/results', login: 'stored credential “insp-ro”', steps: ['select combobox “Status” = Completed', 'click button “Apply filter”', 'extract table “Results”'], checks: ['at least one row', 'Status equals Completed', 'row count within 10% of last run'], dest: 'table:insp_daily' }) },
      { name: 'Licence register export', site: 'Licensing portal', dest: 'table:licences', time: '06:00', owner: mariam, rows: 1284, outcome: () => 'r',
        spec: specFor({ url: 'https://licensing.example/register', login: 'stored credential “licensing-svc”', steps: ['select combobox “Region” = GCC', 'click button “Apply filter”', 'extract table “Register”'], checks: ['at least one row', 'Region equals GCC'], dest: 'table:licences' }) },
      { name: 'Pesticide registry sync', site: 'Registry site', dest: 'file:pesticides', time: '04:00', owner: omar, rows: 312, outcome: (d) => (d === 18 ? 'd' : 'r'),
        spec: specFor({ url: 'https://registry.example/pesticides', login: 'none', steps: ['select combobox “Type” = Registered', 'click button “Apply filter”', 'extract table “Products”'], checks: ['at least one row'], dest: 'file:pesticides' }) },
      { name: 'Retail price survey', site: 'Retailer site', dest: 'table:prices', time: '07:15', owner: omar, rows: 96, outcome: () => 'r',
        spec: specFor({ url: 'https://retailer.example/prices', login: 'stored credential “retail-ro”', steps: ['select combobox “Category” = Staples', 'click button “Search”', 'extract table “Price list”'], checks: ['at least one row'], dest: 'table:prices' }) },
      { name: 'Lab results intake', site: 'Lab portal', dest: 'table:lab_results', time: '08:00', owner: mariam, rows: 220, outcome: (d) => (d >= 11 ? 'x' : 'r'), paused: true,
        spec: specFor({ url: 'https://lab.example/results', login: 'stored credential “lab-ro”', steps: ['click button “This week”', 'extract table “Results”'], checks: ['at least one row'], dest: 'table:lab_results' }) },
    ];

    for (const d of defs) {
      const rpa = (await c.query('insert into rpas (name,site,destination,schedule_label,schedule_time,schedule_hours,owner_id) values ($1,$2,$3,$4,$5,24,$6) returning id', [d.name, d.site, d.dest, `Daily ${d.time} ${tz}`, d.time, d.owner])).rows[0].id as number;
      const v3 = (await c.query("insert into rpa_versions (rpa_id,n,state,spec,spec_hash,impact_class,impact,sample,built_by,submitted_at,decided_by,decided_at,decision_reason) values ($1,3,'approved',$2,$3,'low',$4,'[]',$5,$6,$7,$6,'Dry run passed; destination and impact class reviewed') returning id", [rpa, JSON.stringify(d.spec), sha(JSON.stringify(d.spec)), JSON.stringify({ affects: 'Internal reporting', personalData: 'None' }), d.owner, at(40, '10:00'), layla])).rows[0].id as number;
      await c.query('update rpas set active_version_id = $2 where id = $1', [rpa, v3]);
      await audit(defs.find((x) => x.owner === d.owner) ? (d.owner === omar ? 'Omar S.' : 'Mariam K.') : 'Builder', 'version.submitted', rpa, 'v3', 'content hash ' + sha(JSON.stringify(d.spec)).slice(0, 8) + '…', at(40, '09:30'), { versionId: v3 });
      await audit('Layla H.', 'version.approved', rpa, 'v3', 'Dry run passed; destination and impact class reviewed · impact low', at(40, '10:00'), { versionId: v3 });
      let prevRows = d.rows;
      for (let ago = 29; ago >= 0; ago--) {
        const o = d.outcome(ago); if (o === 'x') continue;
        const failed = o === 'f', drift = o === 'd', rows = failed ? 0 : d.rows + Math.round(Math.sin(ago) * d.rows * 0.01);
        const started = at(ago, d.time), dur = failed ? 190000 : drift ? 220000 : 41000;
        const run = (await c.query('insert into runs (rpa_id,version_id,trigger,path,status,drift,started_at,duration_ms,tokens,cost_usd,rows,output_hash,worker,error) values ($1,$2,\'schedule\',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id', [rpa, v3, drift || failed ? 'llm' : 'replay', failed ? 'failed' : 'success', drift, started, dur, failed ? 21500 : drift ? 19000 + ago * 450 : 0, failed ? 0.04 : drift ? 0.03 : 0, rows, failed ? null : sha(`${rpa}-${ago}`), `w${(ago % 3) + 1}`, failed ? 'Check failed: at least one row' : null])).rows[0].id as number;
        const steps: [string, string, string, string][] = [['replay', `navigate ${d.spec.start_url}`, 'Page loaded.', 'ok'], ['replay', 'fill textbox “Username” ← {{USERNAME}}', 'Filled. Origin matched the sign-in site.', 'ok'], ['replay', 'fill textbox “Password” ← {{PASSWORD}}', 'Filled through stdin. Value never in the command line.', 'ok']];
        const mid = d.spec.steps;
        if (!failed && !drift) mid.forEach((s) => steps.push(['replay', s, 'Done.', 'ok']));
        else { steps.push(['replay', mid[0], 'Done.', 'ok'], ['replay', mid[1], 'Not found by role + name. No retry: the site changed.', 'failed'], ['llm', 'browser_snapshot → model call 1', '2,310 tokens. The model reads the page as text, with placeholders only.', 'ok']); if (drift) steps.push(['llm', mid[1].replace('“Apply filter”', '“Apply filters”'), 'Filter applied.', 'ok'], ['llm', mid[2] + ' → submit_result', `${rows} rows, validated against the schema.`, 'ok']); }
        for (const [i, [how, call, result, st]] of steps.entries()) await c.query('insert into run_steps values ($1,$2,$3,$4,$5,$6,$7)', [run, i + 1, how, call, result, st, how === 'llm' ? 3000 : 600]);
        const checks = failed ? [['Output matches the schema', false], ['At least one row', false]] : [['Output matches the schema', true], ['At least one row', true], [`Row count within 10% of last good run (${prevRows})`, true]];
        for (const [i, [label, passed]] of checks.entries()) await c.query('insert into run_checks values ($1,$2,$3,$4)', [run, i + 1, label, passed]);
        if (!failed) prevRows = rows;
        if (ago < 3 || drift || failed) {
          await audit('worker ' + `w${(ago % 3) + 1}`, failed ? 'run.failed' : 'run.completed', rpa, `${d.name} · run ${run}`, failed ? 'Check failed: at least one row' : `${drift ? 'LLM repair' : 'Replay'} · ${rows} rows`, new Date(started.getTime() + dur), { runId: run });
          if (drift) await audit('worker w1', 'drift.detected', rpa, `${d.name} · run ${run}`, 'Replay failed at step 5: element not found by role + name', new Date(started.getTime() + dur), { runId: run });
        }
      }
      if (d.paused) { await c.query('update rpas set paused_by = $2, paused_reason = $3, paused_at = $4 where id = $1', [rpa, sara, 'Source portal in maintenance until further notice', at(11, '09:00')]); await audit('Sara A.', 'rpa.paused', rpa, d.name, 'Source portal in maintenance until further notice', at(11, '09:00')); }
      if (d.name === 'Inspection results, daily') {
        const nspec = { ...d.spec, steps: d.spec.steps.map((s) => s.replace('“Apply filter”', '“Apply filters”')) };
        const v4 = (await c.query("insert into rpa_versions (rpa_id,n,kind,state,spec,spec_hash,impact_class,impact,sample,built_by,submitted_at) values ($1,4,'drift','submitted',$2,$3,'low',$4,'[]',$5,$6) returning id", [rpa, JSON.stringify(nspec), sha(JSON.stringify(nspec)), JSON.stringify({ affects: 'Internal reporting', personalData: 'None' }), mariam, at(1, '05:34')])).rows[0].id;
        await audit('system', 'drift.submitted', rpa, 'v4', 'New trace from LLM repair awaits approval', at(1, '05:34'), { versionId: v4 });
      }
      if (d.name === 'Retail price survey') {
        const nspec = { ...d.spec, steps: ['select combobox “Category” = Staples', 'click button “Show prices”', 'extract table “Price list”'], checks: ['at least one row', 'price within 25% of previous run, per product'] };
        const sample = [['Basmati rice 5 kg', 'Retailer A', '31.50', 'pack', '07:15'], ['Sunflower oil 1.5 L', 'Retailer A', '14.25', 'bottle', '07:15'], ['Eggs, 30 tray', 'Retailer B', '16.00', 'tray', '07:16'], ['Whole milk 1 L', 'Retailer B', '6.75', 'carton', '07:16'], ['Flour 2 kg', 'Retailer A', '8.90', 'pack', '07:17']];
        const v4 = (await c.query("insert into rpa_versions (rpa_id,n,state,spec,spec_hash,impact_class,impact,sample,built_by,submitted_at) values ($1,4,'submitted',$2,$3,'low',$4,$5,$6,$7) returning id", [rpa, JSON.stringify(nspec), sha(JSON.stringify(nspec)), JSON.stringify({ affects: 'Internal price monitoring', personalData: 'None' }), JSON.stringify(sample), omar, at(1, '17:20')])).rows[0].id;
        await audit('Omar S.', 'version.submitted', rpa, 'v4', 'content hash ' + sha(JSON.stringify(nspec)).slice(0, 8) + '…', at(1, '17:20'), { versionId: v4 });
      }
    }
    return true;
  });
}
