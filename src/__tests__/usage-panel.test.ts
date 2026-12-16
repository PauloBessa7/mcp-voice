import fs from 'fs';
import path from 'path';
import vm from 'vm';

const win: any = {};
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'usage-panel.js'), 'utf8'), { window: win, Date, Math, JSON, Number, String, Array, Promise });
const UP = win.UsagePanel;

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const snap = (pct: number, resetsInMin = 102) => ({ five_hour: { used_percentage: pct, resets_at: Math.floor(NOW / 1000) + resetsInMin * 60 } });
function store() {
  const m: Record<string, string> = {};
  return { getItem: (k: string) => (k in m ? m[k] : null), setItem: (k: string, v: string) => { m[k] = v; } };
}

describe('anel do limite de 5h', () => {
  it('63% preenche 63% do perímetro (dashoffset = 37%)', () => {
    const r = UP.limitRing(snap(63), NOW);
    expect(r.pct).toBe(63);
    expect(r.dashoffset).toBeCloseTo(UP.RING_C * 0.37, 6);
    expect(r.tooltip).toMatch(/^5h: 63% · renova às \d{2}:\d{2} \(em 1h42\)$/);
  });

  it('valor do anel bate com used_percentage (±0,5 pt)', () => {
    for (const p of [0, 12.5, 50, 89.9, 100]) {
      const r = UP.limitRing(snap(p), NOW);
      expect(Math.abs((1 - r.dashoffset / UP.RING_C) * 100 - p)).toBeLessThanOrEqual(0.5);
    }
  });

  it('cores nos limiares 70 e 90', () => {
    expect(UP.limitRing(snap(69.9), NOW).level).toBe('ok');
    expect(UP.limitRing(snap(70), NOW).level).toBe('warn');
    expect(UP.limitRing(snap(89.9), NOW).level).toBe('warn');
    expect(UP.limitRing(snap(90), NOW).level).toBe('crit');
  });

  it('sem dado: anel tracejado e tooltip própria; janela expirada: anel vazio', () => {
    const none = UP.limitRing(null, NOW);
    expect(none.state).toBe('none');
    expect(none.tooltip).toBe('sem dados do limite');
    const old = UP.limitRing(snap(80, -5), NOW);
    expect(old.state).toBe('expired');
    expect(old.dashoffset).toBe(UP.RING_C);
    expect(old.tooltip).toBe('janela renovada; aguardando barra de status');
  });

  it('formata duração', () => {
    expect(UP.formatDuration(42 * 60000)).toBe('42min');
    expect(UP.formatDuration(102 * 60000)).toBe('1h42');
  });
});

describe('alertas de 80% e 95%', () => {
  it('dispara 80% uma vez, e não repete ao recarregar na mesma janela', () => {
    const s = store();
    expect(UP.alertsToFire(snap(79), s, NOW)).toEqual([]);
    expect(UP.alertsToFire(snap(81), s, NOW)).toEqual([80]);
    expect(UP.alertsToFire(snap(82), s, NOW)).toEqual([]); // "recarregou": mesmo store
    expect(UP.alertsToFire(snap(96), s, NOW)).toEqual([95]);
    expect(UP.alertsToFire(snap(97), s, NOW)).toEqual([]);
  });

  it('cruzar os dois de uma vez avisa os dois; nova janela zera o controle', () => {
    const s = store();
    expect(UP.alertsToFire(snap(96, 60), s, NOW)).toEqual([80, 95]);
    expect(UP.alertsToFire(snap(85, 300), s, NOW)).toEqual([80]); // resets_at diferente
  });

  it('sem dado ou janela expirada não alerta', () => {
    expect(UP.alertsToFire(null, store(), NOW)).toEqual([]);
    expect(UP.alertsToFire(snap(99, -1), store(), NOW)).toEqual([]);
  });
});

describe('custo da voz', () => {
  it('usa totalCalls e deriva as porcentagens', () => {
    const v = UP.voiceSummary({ totalCalls: 3, voiceTokens: 200 }, 1000, 5);
    expect(v.calls).toBe(3);
    expect(v.pctOfTurn).toBeCloseTo(0.2);
    expect(v.pctOf5h).toBeCloseTo(1);
    expect(UP.voiceText(v)).toContain('3 chamadas');
    expect(UP.voiceText(v)).toContain('20% do turno');
  });

  it('sem dados devolve null/—; soma os contadores quando falta totalCalls', () => {
    expect(UP.voiceSummary(undefined, 10, 1)).toBeNull();
    expect(UP.voiceText(null)).toBe('—');
    expect(UP.voiceSummary({ speakCalls: 1, waiterLaunches: 1, outputReads: 1, forcedSpeaks: 1 }, 0, null).calls).toBe(4);
  });
});
