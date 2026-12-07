import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';

function safeTokenMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export class WsBridge {
  constructor(ptyManager) {
    this.ptyManager = ptyManager;
    this.token = randomBytes(32).toString('hex');
    this.port = 0;
    this.wss = null;
    this.clients = new Set();
    this.unsubscribePty = null;
  }

  async start() {
    if (this.wss) return;
    this.wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });

    await new Promise((resolve, reject) => {
      this.wss.once('listening', () => {
        const addr = this.wss.address();
        this.port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
      this.wss.once('error', reject);
    });

    this.wss.on('connection', (ws, req) => {
      let providedToken = '';
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        providedToken = url.searchParams.get('token') || '';
      } catch {
        providedToken = '';
      }

      if (!safeTokenMatch(providedToken, this.token)) {
        ws.close(4001, 'Unauthorized');
        return;
      }

      const client = {
        ws,
        attachedSessionId: null,
      };
      this.clients.add(client);

      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'sessions', sessions: this.ptyManager.listSessions() }));
      }

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString('utf8'));
        } catch {
          return;
        }
        this._handleMessage(client, msg);
      });

      ws.on('close', () => {
        this.clients.delete(client);
      });
    });

    this.unsubscribePty = this.ptyManager.subscribe((event) => {
      if (event.type === 'sessions') {
        const payload = JSON.stringify(event);
        for (const client of this.clients) {
          if (client.ws.readyState === 1) client.ws.send(payload);
        }
        return;
      }

      if (event.type === 'exit') {
        const payload = JSON.stringify(event);
        for (const client of this.clients) {
          if (client.ws.readyState === 1) {
            client.ws.send(payload);
          }
        }
        return;
      }

      if (event.type === 'output') {
        const payload = JSON.stringify(event);
        for (const client of this.clients) {
          if (client.ws.readyState === 1 && client.attachedSessionId === event.sessionId) {
            client.ws.send(payload);
          }
        }
      }
    });
  }

  _handleMessage(client, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ping') {
      if (client.ws.readyState === 1) client.ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }

    if (msg.type === 'attach' && typeof msg.sessionId === 'string') {
      try {
        const replay = this.ptyManager.getReplay(msg.sessionId);
        client.attachedSessionId = msg.sessionId;
        if (client.ws.readyState === 1) {
          client.ws.send(
            JSON.stringify({
              type: 'replay',
              sessionId: replay.sessionId,
              seq: replay.seq,
              data: replay.data,
              status: replay.status,
              exitCode: replay.exitCode,
              exitSignal: replay.exitSignal,
            })
          );
        }
      } catch (err) {
        if (client.ws.readyState === 1) {
          client.ws.send(
            JSON.stringify({
              type: 'error',
              message: err instanceof Error ? err.message : String(err),
            })
          );
        }
      }
      return;
    }

    if (msg.type === 'input' && typeof msg.sessionId === 'string') {
      try {
        this.ptyManager.write(msg.sessionId, msg.data || '', 'base64');
      } catch {
        // Ignore input for closed session
      }
      return;
    }

    if (msg.type === 'resize' && typeof msg.sessionId === 'string') {
      try {
        this.ptyManager.resize(msg.sessionId, msg.cols, msg.rows);
      } catch {
        // Ignore resize for closed session
      }
    }
  }

  get url() {
    return `ws://127.0.0.1:${this.port}`;
  }

  async close() {
    if (this.unsubscribePty) {
      this.unsubscribePty();
      this.unsubscribePty = null;
    }
    for (const client of this.clients) {
      try {
        client.ws.close(1000, 'Server shutdown');
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
    if (this.wss) {
      await new Promise((resolve) => this.wss.close(() => resolve()));
      this.wss = null;
    }
  }
}
