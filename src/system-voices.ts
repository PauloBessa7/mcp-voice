// Fork local: vozes do macOS (`say -v '?'`) e resolução da voz escolhida na página.
import { execFile } from 'child_process';

export interface SystemVoice { name: string; locale: string }

/** Interpreta a saída de `say -v '?'`: "Luciana            pt_BR    # Olá, meu nome é Luciana." */
export function parseSayVoices(output: string): SystemVoice[] {
  const voices: SystemVoice[] = [];
  for (const line of output.split(/\r?\n/)) {
    const left = line.split('#')[0].trimEnd();
    const m = left.match(/^(.+?)\s+([a-z]{2,3}_[A-Za-z0-9]+)$/);
    if (m) voices.push({ name: m[1].trim(), locale: m[2] });
  }
  return voices;
}

/**
 * `selectedVoice` guardado no servidor: "system" (voz padrão) ou "system:<nome>".
 * Devolve o nome só se existir na lista (nunca repassa texto arbitrário ao `say -v`); senão null = padrão.
 */
export function resolveSayVoice(selectedVoice: string | null | undefined, voices: SystemVoice[]): string | null {
  if (!selectedVoice || !selectedVoice.startsWith('system:')) return null;
  const name = selectedVoice.slice('system:'.length);
  return voices.some(v => v.name === name) ? name : null;
}

let cache: Promise<SystemVoice[]> | null = null;

/** Lista as vozes instaladas (cache do processo). Fora do macOS ou em erro: lista vazia. */
export function listSystemVoices(): Promise<SystemVoice[]> {
  if (!cache) {
    cache = new Promise((resolve) => {
      execFile('say', ['-v', '?'], (err, stdout) => resolve(err ? [] : parseSayVoices(String(stdout))));
    });
  }
  return cache;
}
