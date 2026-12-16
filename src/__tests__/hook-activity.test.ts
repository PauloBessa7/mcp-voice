import { HookWatchdog } from '../hook-activity.js';
import { TestServer } from '../test-utils/test-server.js';

describe('HookWatchdog (relógio injetado)', () => {
  it('expira 90 s sem hooks; um hook dentro do prazo renova; disarm e forget', () => {
    let t = 0; const expired: string[] = [];
    const w = new HookWatchdog(k => expired.push(k), 90_000, () => t);
    w.arm('a');
    t = 60_000; w.touch('a'); w.sweep();
    t = 120_000; w.sweep();            // 60 s desde o último hook
    expect(expired).toEqual([]);
    t = 151_000; w.sweep();            // 91 s
    expect(expired).toEqual(['a']);
    w.sweep(); expect(expired).toHaveLength(1);

    w.arm('b'); w.disarm('b'); t += 200_000; w.sweep();
    expect(expired).toHaveLength(1);

    w.arm('c'); w.forget('c');         // sessão sumiu
    expect(expired).toEqual(['a', 'c']);
    w.touch('zzz');                    // sessão não armada: ignora
    expect(w.isArmed('zzz')).toBe(false);
  });
});

describe('post-tool arma o hookActive e ele expira sem Stop (servidor)', () => {
  let server: TestServer;
  let now: number;
  beforeEach(async () => { server = new TestServer(); now = 1_000_000; server.clock = () => now; await server.start(); });
  afterEach(async () => { await server.stop(); });
  const hook = (p: string) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: 's1' }) });

  it('91 s depois: hookActive falso e evento de estado emitido; novo hook renova', async () => {
    await hook('/api/hooks/post-tool');
    expect(server.hookActive).toBe(true);
    now += 80_000;
    await hook('/api/hooks/pre-speak');    // renova
    now += 80_000;
    server.hookWatchdog.sweep();
    expect(server.hookActive).toBe(true);
    now += 11_000;                         // 91 s desde o último hook
    server.hookWatchdog.sweep();
    expect(server.hookActive).toBe(false);
    expect(server.sseEvents).toContainEqual({ type: 'voice-state', state: 'inactive' });
  });
});
