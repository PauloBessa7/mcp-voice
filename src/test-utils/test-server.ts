import express from 'express';
import type { Express } from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import cors from 'cors';
import { randomUUID} from 'crypto';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { toSpokenText } from '../speakable.js';
import { mountHealth } from '../health.js';
import { HookWatchdog } from '../hook-activity.js';
import { CallState, mountCall } from '../call-state.js';
import { buildSessionList, SessionsNotifier, sessionsSignature, previewSignature } from '../session-view.js';
import { AttachmentStore, mountAttachments, formatUtteranceBody, type AttachmentInfo } from '../attachments.js';
import { WaiterRegistry, mountWaitUtterance, isVoiceInfraToolCall, sessionLabel, type WakeMode } from '../waiters.js';
import { StatuslineStore, mountStatusline } from '../statusline.js';
import { UsageTracker, applyStopResult, type MessageUsage, type VoiceCost } from '../usage.js';

// Mock execAsync for testing - we don't want to actually run TTS
export const ttsCommands: string[] = [];
const execAsync = async (command: string): Promise<{ stdout: string; stderr: string }> => {
  ttsCommands.push(command);
  // Simulate successful execution without actually running the command
  return { stdout: '', stderr: '' };
};

// Utterance types
interface Utterance {
  id: string;
  text: string;
  timestamp: Date;
  status: 'pending' | 'delivered' | 'responded';
  attachments?: AttachmentInfo[];
}

// Conversation message type
interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: Date;
  status?: 'pending' | 'delivered' | 'responded'; // Only for user messages
  terminalText?: string;
  usage?: MessageUsage;
  spokenText?: string;
  voiceCost?: VoiceCost;
  attachments?: AttachmentInfo[];
  fallback?: boolean;
}

// UtteranceQueue class for managing utterances in tests
class UtteranceQueue {
  utterances: Utterance[] = [];
  messages: ConversationMessage[] = []; // Full conversation history

  add(text: string, timestamp?: Date, attachments?: AttachmentInfo[]): Utterance {
    const utterance: Utterance = {
      id: randomUUID(),
      text: text.trim(),
      timestamp: timestamp || new Date(),
      status: 'pending',
      ...(attachments?.length ? { attachments } : {}),
    };

    this.utterances.push(utterance);

    // Also add to messages array
    this.messages.push({
      id: utterance.id,
      role: 'user',
      text: utterance.text,
      timestamp: utterance.timestamp,
      status: utterance.status,
      ...(attachments?.length ? { attachments } : {}),
    });

    return utterance;
  }

  addAssistantMessage(text: string, extra: Partial<ConversationMessage> = {}): ConversationMessage {
    const message: ConversationMessage = {
      id: randomUUID(),
      role: 'assistant',
      text: text.trim(),
      timestamp: new Date(),
      ...extra,
    };
    this.messages.push(message);
    return message;
  }

  getRecentMessages(limit: number = 50): ConversationMessage[] {
    return this.messages
      .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime()) // Oldest first
      .slice(-limit); // Get last N messages
  }

  getRecent(limit: number = 10): Utterance[] {
    return this.utterances
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, limit);
  }

  markDelivered(id: string): void {
    const utterance = this.utterances.find(u => u.id === id);
    if (utterance) {
      utterance.status = 'delivered';

      // Sync status in messages array
      const message = this.messages.find(m => m.id === id && m.role === 'user');
      if (message) {
        message.status = 'delivered';
      }
    }
  }

  markResponded(id: string): void {
    const utterance = this.utterances.find(u => u.id === id);
    if (utterance) {
      utterance.status = 'responded';

      // Sync status in messages array
      const message = this.messages.find(m => m.id === id && m.role === 'user');
      if (message) {
        message.status = 'responded';
      }
    }
  }

  clear(): void {
    this.utterances = [];
    this.messages = []; // Clear conversation too
  }
}

// TTS audio queue - serializes say renders to prevent overlapping audio
interface TtsQueueItem {
  text: string;
  rate: number;
  sessionKey: string | null;
  resolve: (audioId: string) => void;
  reject: (err: Error) => void;
}
const ttsQueue: TtsQueueItem[] = [];
let ttsPlaying = false;

// Mock rendered audio files map (mirrors unified-server.ts)
const renderedAudioFiles = new Map<string, { filePath: string; createdAt: number }>();

async function processTtsQueue() {
  if (ttsPlaying || ttsQueue.length === 0) return;
  ttsPlaying = true;
  const item = ttsQueue.shift()!;
  try {
    // Mock render: generate a fake audioId and store in map
    const audioId = randomUUID();
    renderedAudioFiles.set(audioId, { filePath: `/tmp/mcp-voice-hooks-tts-${audioId}.m4a`, createdAt: Date.now() });
    item.resolve(audioId);
  } catch (error) {
    item.reject(error instanceof Error ? error : new Error(String(error)));
  } finally {
    ttsPlaying = false;
    processTtsQueue();
  }
}

function enqueueTts(text: string, rate: number, sessionKey: string | null = null): Promise<string> {
  return new Promise((resolve, reject) => {
    ttsQueue.push({ text, rate, sessionKey, resolve, reject });
    processTtsQueue();
  });
}

function clearTtsQueue() {
  while (ttsQueue.length > 0) {
    const item = ttsQueue.shift()!;
    item.reject(new Error('TTS queue cleared'));
  }
  ttsPlaying = false;
}

// Voice preferences type
interface VoicePreferences {
  voiceActive: boolean;
  selectedVoice: string;
  speechRate: number;
  feedbackSoundMode: 'once' | 'continuous' | 'off';
}

// Background voice enforcement: when enabled, inactive sessions must speak after tool use

// Per-session state (mirrors unified-server.ts)
interface SessionState {
  key: string;
  sessionId: string;
  agentId: string | null;
  agentType: string | null;
  queue: UtteranceQueue;
  lastToolUseTimestamp: Date | null;
  lastSpeakTimestamp: Date | null;
  lastActivity: Date;
}

// Composite key helper
function compositeKey(sessionId: string, agentId?: string | null): string {
  return JSON.stringify([sessionId, agentId || 'main']);
}

/**
 * TestServer provides a real HTTP server for integration testing.
 * It mimics the core functionality of unified-server.ts but with isolated state.
 */
export class TestServer {
  private app: Express;
  private server: http.Server | null = null;
  private voicePreferences: VoicePreferences;
  public port: number = 0;
  private startedAt = 0;
  public url: string = '';

  // Multi-session state
  public sessions = new Map<string, SessionState>();
  public selectedSessionKey: string | null = null;
  public speakWhitelist = new Map<string, { count: number; expiry: number; sessionKey: string }>();
  private whitelistTTL = 5000;
  public backgroundVoiceEnforcement = false;
  public sseEvents: Record<string, unknown>[] = [];
  public attachmentStore = new AttachmentStore(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-attach-')));
  public statuslineStore = new StatuslineStore((sessionId, snapshot) => {
    this.sseEvents.push({ type: 'statusline-update', sessionId, snapshot });
  });
  public usageTracker = new UsageTracker(process.env.MCP_VOICE_HOOKS_USAGE_FILE);
  public lastStopTracking: Promise<unknown> = Promise.resolve();
  public waiterRegistry = new WaiterRegistry();
  public sessionCwds = new Map<string, string>();
  public sessionHookAt = new Map<string, number>();
  public clock: () => number = () => Date.now();
  /** Espelha o "pensando" do servidor: expira o hookActive sem hooks por 90 s. */
  public hookActive = false;
  public hookWatchdog = new HookWatchdog(() => {
    this.hookActive = false;
    this.sseEvents.push({ type: 'voice-state', state: 'inactive' });
  }, 90_000, () => this.clock());
  public callState = new CallState((key, active, since) => {
    this.sseEvents.push({ type: 'call-status', sessionKey: key, active, since: since ? new Date(since).toISOString() : null });
    this.sessionsNotifier.check();
  });
  public sessionsNotifier = new SessionsNotifier(
    () => sessionsSignature(this.sessionList()),
    () => this.sseEvents.push({ type: 'sessions-changed' }),
    () => previewSignature(this.sessionList()),
    50,
  );
  public sessionList() {
    return buildSessionList(
      Array.from(this.sessions.values()).map(s => ({ ...s, cwd: this.sessionCwds.get(s.key) ?? null, lastHookAt: this.sessionHookAt.has(s.key) ? new Date(this.sessionHookAt.get(s.key)!) : null })),
      { selectedKey: this.selectedSessionKey, registry: this.waiterRegistry, isInCall: (k) => this.callState.isActive(k) },
    );
  }
  public wakeMode: WakeMode = 'hold'; // os testes antigos assumem "hold"; o servidor real usa "background" por padrão
  public waitScript = '/fake/bin/wait-voice.sh';

  constructor() {
    this.waiterRegistry.onChange((key, alive) => { this.sseEvents.push({ type: 'waiter-status', sessionKey: key, alive }); this.sessionsNotifier.check(); });
    this.app = express();
    this.voicePreferences = {
      voiceActive: false,
      selectedVoice: 'browser',
      speechRate: 200,
      feedbackSoundMode: 'continuous'
    };

    this.setupMiddleware();
    this.setupRoutes();
  }

  private setupMiddleware(): void {
    this.app.use(cors());
    this.app.use(express.json());
  }

  private parseCompositeKey(body: any): { key: string; sessionId: string; agentId: string | null; agentType: string | null } {
    const sessionId = body?.session_id || 'default';
    const agentId = body?.agent_id || null;
    const agentType = body?.agent_type || null;
    const key = compositeKey(sessionId, agentId);
    if (typeof body?.cwd === 'string' && body.cwd) this.sessionCwds.set(key, body.cwd);
    this.sessionHookAt.set(key, Date.now());
    this.hookWatchdog.touch(key);
    return { key, sessionId, agentId, agentType };
  }

  private getOrCreateSession(key: string, sessionId?: string, agentId?: string | null, agentType?: string | null): SessionState {
    let session = this.sessions.get(key);
    if (!session) {
      session = {
        key,
        sessionId: sessionId || 'default',
        agentId: agentId || null,
        agentType: agentType || null,
        queue: new UtteranceQueue(),
        lastToolUseTimestamp: null,
        lastSpeakTimestamp: null,
        lastActivity: new Date(),
      };
      this.sessions.set(key, session);
      this.sessionsNotifier.check();
    }
    session.lastActivity = new Date();
    return session;
  }

  private getActiveSession(): SessionState | null {
    if (this.selectedSessionKey) {
      const session = this.sessions.get(this.selectedSessionKey);
      if (session) return session;
    }
    // No active session set — only return default if no real sessions exist
    const hasRealSessions = Array.from(this.sessions.values()).some(s => s.sessionId !== 'default');
    if (!hasRealSessions) {
      const defaultKey = compositeKey('default');
      return this.getOrCreateSession(defaultKey);
    }
    return null;
  }

  private getActiveSessionOrFirst(): SessionState {
    const active = this.getActiveSession();
    if (active) return active;
    const first = this.sessions.values().next().value;
    if (first) return first;
    const defaultKey = compositeKey('default');
    return this.getOrCreateSession(defaultKey);
  }

  private isSelectedKey(key: string): boolean {
    return this.selectedSessionKey !== null && key === this.selectedSessionKey;
  }

  private autoSelectIfNone(key: string): void {
    // Primeira sessão real (agente principal): traz a fila do placeholder "default"
    const [firstSid, firstAgent] = JSON.parse(key) as [string, string];
    if (firstSid !== 'default' && firstAgent === 'main' &&
      !Array.from(this.sessions.values()).some(x => x.sessionId !== 'default' && x.key !== key)) {
      const dk = JSON.stringify(['default', 'main']);
      const ds = this.sessions.get(dk);
      if (ds && (ds.queue.utterances.length > 0 || ds.queue.messages.length > 0)) {
        const ns = this.getOrCreateSession(key, firstSid);
        ns.queue.utterances.push(...ds.queue.utterances);
        ns.queue.messages.push(...ds.queue.messages);
        ds.queue.utterances = [];
        ds.queue.messages = [];
      }
    }
    if (this.selectedSessionKey === null) {
      this.selectedSessionKey = key;

      // Migrate data from default session to first real session
      const parsed = JSON.parse(key) as [string, string];
      const newSessionId = parsed[0];
      if (newSessionId !== 'default') {
        const defaultKey = JSON.stringify(['default', 'main']);
        const defaultSession = this.sessions.get(defaultKey);
        if (defaultSession && (defaultSession.queue.utterances.length > 0 || defaultSession.queue.messages.length > 0)) {
          const newSession = this.getOrCreateSession(key, newSessionId);
          for (const utterance of defaultSession.queue.utterances) {
            newSession.queue.utterances.push(utterance);
          }
          for (const message of defaultSession.queue.messages) {
            newSession.queue.messages.push(message);
          }
          defaultSession.queue.utterances = [];
          defaultSession.queue.messages = [];
        }
      }
    } else {
      const currentSelected = this.sessions.get(this.selectedSessionKey);
      const parsed = JSON.parse(key) as [string, string];
      const newSessionId = parsed[0];

      if (currentSelected && currentSelected.sessionId === 'default' && newSessionId !== 'default') {
        // If the current selection is a default session and this is a real session, upgrade
        // Migrate data from default session
        const newSession = this.getOrCreateSession(key, newSessionId);
        if (currentSelected.queue.utterances.length > 0 || currentSelected.queue.messages.length > 0) {
          for (const utterance of currentSelected.queue.utterances) {
            newSession.queue.utterances.push(utterance);
          }
          for (const message of currentSelected.queue.messages) {
            newSession.queue.messages.push(message);
          }
          currentSelected.queue.utterances = [];
          currentSelected.queue.messages = [];
        }
        this.selectedSessionKey = key;
      }
      // Other sessions don't auto-select — browser selection is authoritative
    }
  }

  private addToWhitelist(text: string, sessionKey: string): void {
    const existing = this.speakWhitelist.get(text);
    const expiry = Date.now() + this.whitelistTTL;
    if (existing) {
      existing.count++;
      existing.expiry = expiry;
      existing.sessionKey = sessionKey;
    } else {
      this.speakWhitelist.set(text, { count: 1, expiry, sessionKey });
    }
  }

  private checkWhitelist(text: string): { matched: boolean; sessionKey?: string } {
    this.cleanupWhitelist();
    const entry = this.speakWhitelist.get(text);
    if (entry && entry.count > 0) {
      const sessionKey = entry.sessionKey;
      entry.count--;
      if (entry.count === 0) {
        this.speakWhitelist.delete(text);
      }
      return { matched: true, sessionKey };
    }
    return { matched: false };
  }

  private cleanupWhitelist(): void {
    const now = Date.now();
    for (const [text, entry] of this.speakWhitelist) {
      if (entry.expiry < now) {
        this.speakWhitelist.delete(text);
      }
    }
  }

  private setupRoutes(): void {
    // POST /api/potential-utterances
    this.app.post('/api/potential-utterances', (req, res) => {
      const { text, timestamp } = req.body;
      const attachmentIds: unknown[] = Array.isArray(req.body.attachments) ? req.body.attachments : [];
      const attachments: AttachmentInfo[] = [];
      for (const id of attachmentIds) {
        const a = typeof id === 'string' ? this.attachmentStore.get(id) : null;
        if (!a) { res.status(400).json({ error: 'Anexo não encontrado (pode ter expirado).' }); return; }
        attachments.push(a);
      }

      if ((!text || !String(text).trim()) && attachments.length === 0) {
        res.status(400).json({ error: 'Text is required' });
        return;
      }

      const session = this.getActiveSessionOrFirst();
      const parsedTimestamp = timestamp ? new Date(timestamp) : undefined;
      const utterance = session.queue.add(text || '', parsedTimestamp, attachments);
      this.sessionsNotifier.check();
      res.json({
        success: true,
        utterance: {
          id: utterance.id,
          text: utterance.text,
          timestamp: utterance.timestamp,
          status: utterance.status,
          ...(attachments.length ? { attachments } : {}),
        },
      });
    });

    // GET /api/utterances
    this.app.get('/api/utterances', (req, res) => {
      const limit = parseInt(req.query.limit as string) || 10;
      const session = this.getActiveSessionOrFirst();
      const utterances = session.queue.getRecent(limit);

      res.json({
        utterances: utterances.map(u => ({
          id: u.id,
          text: u.text,
          timestamp: u.timestamp,
          status: u.status,
        })),
      });
    });

    // GET /api/conversation
    this.app.get('/api/conversation', (req, res) => {
      const limit = parseInt(req.query.limit as string) || 50;
      const session = this.getActiveSessionOrFirst();
      const messages = session.queue.getRecentMessages(limit);

      res.json({
        messages: messages.map(m => ({
          id: m.id,
          role: m.role,
          text: m.text,
          timestamp: m.timestamp,
          status: m.status, // Only present for user messages
          terminalText: m.terminalText,
          usage: m.usage,
          attachments: m.attachments,
          spokenText: m.spokenText,
          voiceCost: m.voiceCost,
          fallback: m.fallback,
        }))
      });
    });

    mountStatusline(this.app, this.statuslineStore, () => this.getActiveSessionOrFirst().sessionId);

    // GET /api/usage
    this.app.get('/api/usage', (req, res) => {
      res.json(this.usageTracker.query({
        session: typeof req.query.session === 'string' ? req.query.session : undefined,
        since: typeof req.query.since === 'string' ? req.query.since : undefined,
        limit: parseInt(req.query.limit as string) || undefined,
      }));
    });

    // GET /api/utterances/status
    this.app.get('/api/utterances/status', (_req, res) => {
      const session = this.getActiveSessionOrFirst();
      const total = session.queue.utterances.length;
      const pending = session.queue.utterances.filter(u => u.status === 'pending').length;
      const delivered = session.queue.utterances.filter(u => u.status === 'delivered').length;
      const responded = session.queue.utterances.filter(u => u.status === 'responded').length;

      res.json({
        total,
        pending,
        delivered,
        responded,
      });
    });

    // POST /api/wait-for-utterances (simplified for testing - doesn't actually wait)
    this.app.post('/api/wait-for-utterances', (_req, res) => {
      if (!this.voicePreferences.voiceActive) {
        res.status(400).json({
          success: false,
          error: 'Voice input is not active. Cannot wait for utterances when voice input is disabled.'
        });
        return;
      }

      const session = this.getActiveSessionOrFirst();
      // For testing, just check immediately without polling
      const pendingUtterances = session.queue.utterances
        .filter(u => u.status === 'pending')
        .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

      if (pendingUtterances.length > 0) {
        pendingUtterances.forEach(u => {
          session.queue.markDelivered(u.id);
        });

        res.json({
          success: true,
          utterances: pendingUtterances.map(u => ({
            id: u.id,
            text: u.text,
            timestamp: u.timestamp,
            status: 'delivered'
          })),
          count: pendingUtterances.length,
          waitTime: 0
        });
      } else {
        // No utterances - return empty
        res.json({
          success: true,
          utterances: [],
          count: 0,
          message: 'Timeout waiting for utterances',
          waitTime: 0
        });
      }
    });

    // POST /api/dequeue-utterances
    this.app.post('/api/dequeue-utterances', (_req, res) => {
      if (!this.voicePreferences.voiceActive) {
        res.status(400).json({
          success: false,
          error: 'Voice input is not active. Cannot dequeue utterances when voice input is disabled.'
        });
        return;
      }

      const session = this.getActiveSessionOrFirst();
      const pendingUtterances = session.queue.utterances
        .filter(u => u.status === 'pending')
        .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

      pendingUtterances.forEach(u => {
        session.queue.markDelivered(u.id);
      });

      res.json({
        success: true,
        utterances: pendingUtterances.map(u => ({
          text: u.text,
          timestamp: u.timestamp,
        })),
      });
    });

    // POST /api/speak
    this.app.post('/api/speak', async (req, res) => {
      const { text } = req.body;

      if (!text || !text.trim()) {
        res.status(400).json({ error: 'Text is required' });
        return;
      }

      if (!this.voicePreferences.voiceActive) {
        res.status(400).json({
          error: 'Voice responses are disabled',
          message: 'Cannot speak when voice responses are disabled'
        });
        return;
      }

      // Check whitelist if any session exists
      let whitelistSessionKey: string | undefined;
      if (this.selectedSessionKey !== null) {
        const whitelistResult = this.checkWhitelist(text);
        if (!whitelistResult.matched) {
          // Not whitelisted — unexpected since pre-speak now always whitelists.
          res.json({
            success: true,
            message: 'Text spoken successfully',
            respondedCount: 0
          });
          return;
        }
        whitelistSessionKey = whitelistResult.sessionKey;
      }

      // Only play TTS audio if the speaking session is the browser-selected one
      const speakingSessionKey = whitelistSessionKey || this.selectedSessionKey;
      const isBrowserSelected = !this.selectedSessionKey || speakingSessionKey === this.selectedSessionKey;

      try {
        // Use the session from the whitelist entry for correct routing
        const session = whitelistSessionKey
          ? (this.sessions.get(whitelistSessionKey) || this.getActiveSessionOrFirst())
          : this.getActiveSessionOrFirst();

        const spokenText = toSpokenText(text);
        const message = session.queue.addAssistantMessage(text, { spokenText });
        this.sessionsNotifier.check();
        if (isBrowserSelected) {
          this.sseEvents.push({ type: 'speak', text, spokenText, messageId: message.id, sessionKey: speakingSessionKey });
          // Use macOS say command for TTS (mocked in tests); nada a ler → sem áudio
          if (spokenText) await execAsync(`say "${spokenText.replace(/"/g, '\\"')}"`);
        }

        // Mark all delivered utterances as responded
        const deliveredUtterances = session.queue.utterances.filter(u => u.status === 'delivered');
        deliveredUtterances.forEach(u => {
          session.queue.markResponded(u.id);
        });

        session.lastSpeakTimestamp = new Date();

        res.json({
          success: true,
          message: 'Text spoken successfully',
          messageId: message.id,
          spokenText,
          respondedCount: deliveredUtterances.length
        });
      } catch (error) {
        res.status(500).json({
          error: `Failed to speak: ${error instanceof Error ? error.message : String(error)}`
        });
      }
    });

    // POST /api/voice-active
    this.app.post('/api/voice-active', (req, res) => {
      const { active } = req.body;

      if (typeof active !== 'boolean') {
        res.status(400).json({ error: 'active must be a boolean' });
        return;
      }

      this.voicePreferences.voiceActive = active;
      res.json({ success: true });
    });

    // POST /api/background-voice-enforcement
    this.app.post('/api/background-voice-enforcement', (req, res) => {
      const { enabled } = req.body;
      this.backgroundVoiceEnforcement = !!enabled;
      res.json({ success: true, enabled: this.backgroundVoiceEnforcement });
    });

    // GET /api/background-voice-enforcement
    this.app.get('/api/background-voice-enforcement', (_req, res) => {
      res.json({ enabled: this.backgroundVoiceEnforcement });
    });

    // DELETE /api/utterances
    this.app.delete('/api/utterances', (_req, res) => {
      const session = this.getActiveSessionOrFirst();
      session.queue.clear();
      clearTtsQueue();
      res.json({ success: true });
    });

    // DELETE /api/tts-queue - clear TTS queue and stop current playback
    this.app.delete('/api/tts-queue', (_req, res) => {
      const queueLength = ttsQueue.length;
      const wasPlaying = ttsPlaying;
      clearTtsQueue();
      res.json({
        success: true,
        message: 'Cleared TTS queue',
        clearedCount: queueLength,
        stoppedPlaying: wasPlaying
      });
    });

    // GET /api/tts-audio/:id - serve rendered audio files
    this.app.get('/api/tts-audio/:id', (req, res) => {
      const { id } = req.params;
      const fileInfo = renderedAudioFiles.get(id);

      if (!fileInfo) {
        res.status(404).json({ error: 'Audio file not found' });
        return;
      }

      // Return empty buffer with correct content type (mock)
      res.set('Content-Type', 'audio/mp4');
      res.send(Buffer.alloc(0));
    });

    // POST /api/selected-voice - sync voice selection from browser
    this.app.post('/api/selected-voice', (req, res) => {
      const { selectedVoice } = req.body;

      if (!selectedVoice || typeof selectedVoice !== 'string') {
        res.status(400).json({ error: 'selectedVoice is required' });
        return;
      }

      this.voicePreferences.selectedVoice = selectedVoice;
      const { speechRate, feedbackSoundMode } = req.body;
      if (typeof speechRate === 'number' && speechRate > 0) {
        this.voicePreferences.speechRate = Math.max(50, Math.min(500, Math.round(speechRate)));
      }
      const VALID_FEEDBACK_MODES = new Set(['once', 'continuous', 'off']);
      if (typeof feedbackSoundMode === 'string' && VALID_FEEDBACK_MODES.has(feedbackSoundMode)) {
        this.voicePreferences.feedbackSoundMode = feedbackSoundMode as 'once' | 'continuous' | 'off';
      }
      res.json({ success: true, selectedVoice, speechRate: this.voicePreferences.speechRate, feedbackSoundMode: this.voicePreferences.feedbackSoundMode });
    });

    // POST /api/validate-action
    this.app.post('/api/validate-action', (req, res) => {
      const { action } = req.body;

      if (!action || !['tool-use', 'stop'].includes(action)) {
        res.status(400).json({ error: 'Invalid action. Must be "tool-use" or "stop"' });
        return;
      }

      const session = this.getActiveSessionOrFirst();

      // Check for pending utterances (only if voice input is active)
      if (this.voicePreferences.voiceActive) {
        const pendingUtterances = session.queue.utterances.filter(u => u.status === 'pending');
        if (pendingUtterances.length > 0) {
          res.json({
            allowed: false,
            requiredAction: 'dequeue_utterances',
            reason: `${pendingUtterances.length} pending utterance(s) must be dequeued first. Please use dequeue_utterances to process them.`
          });
          return;
        }
      }

      // Check for delivered but unresponded utterances (when voice enabled)
      if (this.voicePreferences.voiceActive) {
        const deliveredUtterances = session.queue.utterances.filter(u => u.status === 'delivered');
        if (deliveredUtterances.length > 0) {
          res.json({
            allowed: false,
            requiredAction: 'speak',
            reason: `${deliveredUtterances.length} delivered utterance(s) require voice response. Please use the speak tool to respond before proceeding.`
          });
          return;
        }
      }

      // For stop action, check if we should wait (only if voice input is active)
      if (action === 'stop' && this.voicePreferences.voiceActive) {
        if (session.queue.utterances.length > 0) {
          res.json({
            allowed: false,
            requiredAction: 'wait_for_utterance',
            reason: 'Assistant tried to end its response. Stopping is not allowed without first checking for voice input. Assistant should now use wait_for_utterance to check for voice input'
          });
          return;
        }
      }

      // All checks passed - action is allowed
      res.json({
        allowed: true
      });
    });

    // GET /api/sessions
    this.app.get('/api/sessions', (_req, res) => {
      res.json({
        sessions: this.sessionList(),
        activeKey: this.selectedSessionKey,
      });
    });

    mountCall(this.app, this.callState, (k) => (this.sessions.has(k) ? k : (Array.from(this.sessions.values()).find(x => x.sessionId === k && !x.agentId)?.key ?? null)));

    // POST /api/active-session
    this.app.post('/api/active-session', (req, res) => {
      const { key } = req.body;

      if (!key || !this.sessions.has(key)) {
        res.status(400).json({ error: 'Invalid session key' });
        return;
      }

      this.selectedSessionKey = key;
      res.json({
        success: true,
        activeKey: this.selectedSessionKey,
      });
    });

    // HTML routes for UI
    this.app.get('/', (_req, res) => {
      // Messenger is now index.html
      const publicDir = path.join(process.cwd(), 'public');
      res.sendFile(path.join(publicDir, 'index.html'));
    });

    this.app.get('/messenger', (_req, res) => {
      // Messenger is now index.html
      const publicDir = path.join(process.cwd(), 'public');
      res.sendFile(path.join(publicDir, 'index.html'));
    });

    mountAttachments(this.app, this.attachmentStore);
    mountHealth(this.app, {
      version: 'test', port: () => this.port, httpsPort: () => null, mode: 'standalone',
      startedAt: () => this.startedAt, now: () => this.clock(), sessionCount: () => this.sessions.size,
    });

    mountWaitUtterance(this.app, {
      registry: this.waiterRegistry,
      getSession: (key, sessionId, agentId) => this.getOrCreateSession(key, sessionId, agentId, null),
      format: (us) => `Assistant received voice input from the user (${us.length} utterance${us.length !== 1 ? 's' : ''}):\n\n${us.map(u => formatUtteranceBody(u)).join('\n')}`,
      pollMs: 10,
      isInCall: (k) => this.callState.isActive(k),
    });

    // Hook endpoints for testing
    this.app.post('/api/hooks/stop', (req, res) => {
      const { key, sessionId, agentId, agentType } = this.parseCompositeKey(req.body);
      this.autoSelectIfNone(key);
      const session = this.getOrCreateSession(key, sessionId, agentId, agentType);

      if (typeof req.body?.transcript_path === 'string') {
        this.lastStopTracking = this.usageTracker.handleStop({
          transcriptPath: req.body.transcript_path,
          sessionId: session.sessionId,
          cwd: req.body.cwd,
          lastAssistantMessage: req.body.last_assistant_message,
          fiveHour: this.statuslineStore.get(session.sessionId)?.five_hour,
          messages: session.queue.messages.map(m => ({ id: m.id, role: m.role, text: m.text, timestamp: m.timestamp, status: m.status })),
        }).then(result => {
          if (!result) return;
          let last = session.queue.messages.find(m => m.id === result.assistantMessageId);
          if (!last && result.fallbackText) last = session.queue.addAssistantMessage(result.fallbackText, { spokenText: '', fallback: true });
          if (last) applyStopResult(last, result);
        });
      }

      // Inactive session: enforce "must speak after tool use" when enforcement is on OR voice responses enabled
      if (!this.isSelectedKey(key)) {
        const enforceSpeak = this.backgroundVoiceEnforcement;
        if (enforceSpeak && session.lastToolUseTimestamp &&
          (!session.lastSpeakTimestamp || session.lastSpeakTimestamp < session.lastToolUseTimestamp)) {
          res.json({
            decision: 'block',
            reason: 'Assistant must use the speak tool to provide a response before stopping. Your voice output will be stored in session history.'
          });
          return;
        }
        res.json({ decision: 'approve' });
        return;
      }

      // Check for pending utterances
      const pendingUtterances = session.queue.utterances.filter(u => u.status === 'pending');
      if (pendingUtterances.length > 0) {
        res.json({
          decision: 'block',
          reason: `There are ${pendingUtterances.length} pending utterances. Please check for new voice input before stopping.`
        });
        return;
      }

      // Check for unresponded utterances (when voice responses enabled)
      if (this.voicePreferences.voiceActive) {
        const deliveredUtterances = session.queue.utterances.filter(u => u.status === 'delivered');
        if (deliveredUtterances.length > 0) {
          res.json({
            decision: 'block',
            reason: `There are ${deliveredUtterances.length} unresponded utterances. Please speak your response before stopping.`
          });
          return;
        }
      }

      if (!session.agentId && this.callState.isActive(key)) {
        const d = this.waiterRegistry.decideCallStop(key, session.sessionId, this.waitScript);
        if (d.decision === 'block' || !this.waiterRegistry.isAlive(key)) { res.json(d); return; }
      }

      if (this.wakeMode === 'background' && !session.agentId) {
        res.json(this.waiterRegistry.decideStop(key, session.sessionId, this.waitScript));
        return;
      }

      res.json({ decision: 'approve' });
    });

    // Pre-speak hook — all sessions get whitelisted for TTS
    // The /api/speak endpoint decides whether to actually play audio
    // based on which session the browser has selected.
    this.app.post('/api/hooks/pre-speak', (req, res) => {
      const { key, sessionId, agentId, agentType } = this.parseCompositeKey(req.body);
      this.autoSelectIfNone(key);
      const session = this.getOrCreateSession(key, sessionId, agentId, agentType);
      const speakText = req.body?.tool_input?.text;

      // Check for pending utterances (applies to all sessions)
      const pendingUtterances = session.queue.utterances.filter(u => u.status === 'pending');
      if (pendingUtterances.length > 0) {
        res.json({
          decision: 'block',
          reason: `There are ${pendingUtterances.length} pending utterances. Please dequeue them before speaking.`
        });
        return;
      }

      // Always whitelist the text (regardless of selected session)
      if (speakText) {
        this.addToWhitelist(speakText, key);
      }

      res.json({ decision: 'approve' });
    });

    // Post-tool hook
    this.app.post('/api/hooks/post-tool', (req, res) => {
      const { key, sessionId, agentId, agentType } = this.parseCompositeKey(req.body);
      this.autoSelectIfNone(key);
      const session = this.getOrCreateSession(key, sessionId, agentId, agentType);

      // Inactive session: still track tool use but don't route voice
      if (!this.isSelectedKey(key)) {
        if (!isVoiceInfraToolCall(req.body)) session.lastToolUseTimestamp = new Date();
        res.json({ decision: 'approve' });
        return;
      }

      this.hookActive = true;
      this.hookWatchdog.arm(key);

      // Check for pending utterances and dequeue
      const pendingUtterances = session.queue.utterances.filter(u => u.status === 'pending');
      if (pendingUtterances.length > 0) {
        // Dequeue them
        for (const u of pendingUtterances) {
          u.status = 'delivered';
        }
        const texts = pendingUtterances.map(u => u.text).join('\n');
        res.json({
          decision: 'block',
          reason: `Voice input received:\n${texts}\n\nPlease respond to the voice input.`
        });
        return;
      }

      res.json({ decision: 'approve' });
    });
  }

  /**
   * Start the server on a random available port
   */
  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = this.app.listen(0, () => {
        const address = this.server!.address() as AddressInfo;
        this.port = address.port;
        this.startedAt = this.clock();
        this.url = `http://localhost:${this.port}`;
        resolve();
      });

      this.server.on('error', reject);
    });
  }

  /**
   * Stop the server and clean up resources
   */
  async stop(): Promise<void> {
    try { fs.rmSync(this.attachmentStore.dir, { recursive: true, force: true }); } catch { /* ignore */ }
    if (this.server) {
      return new Promise((resolve, reject) => {
        this.server!.close((err) => {
          if (err) {
            reject(err);
          } else {
            this.server = null;
            resolve();
          }
        });
      });
    }
  }

  /**
   * Get the Express app instance for testing with supertest
   */
  getApp(): Express {
    return this.app;
  }

  /**
   * Get the active session's queue for direct state inspection in tests
   */
  getQueue(): UtteranceQueue {
    return this.getActiveSessionOrFirst().queue;
  }

  /**
   * Get voice preferences for state inspection
   */
  getVoicePreferences(): VoicePreferences {
    return this.voicePreferences;
  }

  /**
   * Reset all state (useful between tests)
   */
  reset(): void {
    this.sessions.clear();
    this.voicePreferences = {
      voiceActive: false,
      selectedVoice: 'browser',
      speechRate: 200,
      feedbackSoundMode: 'continuous'
    };
    this.selectedSessionKey = null;
    this.speakWhitelist.clear();
    this.backgroundVoiceEnforcement = false;
    clearTtsQueue();
    renderedAudioFiles.clear();
  }
}
