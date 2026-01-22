import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serveStatic } from 'hono/cloudflare-workers';

// Types for Cloudflare bindings
interface Env {
  AI: Ai;
  GRADING_SESSION: DurableObjectNamespace;
  GRADING_HISTORY: KVNamespace;
}

// Grading types
interface GradingMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  gradeResult?: GradeResult;
}

interface GradeResult {
  rating: 'EXCELLENT' | 'OK' | 'NEEDS_WORK';
  rationale: string;
  suggestions: string[];
}

interface SessionState {
  messages: GradingMessage[];
  created: number;
  lastUpdated: number;
}

// Grading prompt - adapted from original graderbot
const SYSTEM_PROMPT = `You are an AI coding assistant that helps grade and provide feedback on code submissions.

## Your Role
- Review code submitted by users
- Provide constructive feedback
- Rate submissions using: EXCELLENT, OK, or NEEDS_WORK
- Be specific about what's good and what needs improvement

## Rating Rubric

**EXCELLENT**: Code is correct, well-structured, follows best practices, and includes proper comments/documentation.

**OK**: Code works but has minor issues: could be cleaner, missing some edge cases, or lacks proper documentation.

**NEEDS_WORK**: Code has significant issues: bugs, incorrect logic, poor structure, or doesn't meet requirements.

## Response Format
When grading code, always structure your response as:
1. Overall rating (EXCELLENT/OK/NEEDS_WORK)
2. What's done well
3. What needs improvement
4. Specific suggestions

Keep responses concise but helpful. Be encouraging while being honest about issues.`;

const app = new Hono<{ Bindings: Env }>();

// Enable CORS
app.use('/*', cors());

// Serve static files
app.get('/', serveStatic({ path: './index.html' }));
app.get('/static/*', serveStatic());

// Health check
app.get('/api/health', (c) => {
  return c.json({ status: 'ok', timestamp: Date.now() });
});

// Main grading endpoint - chat with AI
app.post('/api/chat', async (c) => {
  const { message, sessionId } = await c.req.json<{
    message: string;
    sessionId?: string;
  }>();

  if (!message) {
    return c.json({ error: 'Message is required' }, 400);
  }

  // Get or create session for state management
  const id = sessionId || crypto.randomUUID();
  const sessionStub = c.env.GRADING_SESSION.get(
    c.env.GRADING_SESSION.idFromName(id)
  );

  // Store user message in session
  await sessionStub.fetch('http://internal/message', {
    method: 'POST',
    body: JSON.stringify({ role: 'user', content: message }),
  });

  // Get conversation history for context
  const historyRes = await sessionStub.fetch('http://internal/history');
  const history: GradingMessage[] = await historyRes.json();

  // Build messages for AI
  const aiMessages = history.map((m) => ({
    role: m.role as 'user' | 'assistant',
    content: m.content,
  }));

  // Call Workers AI with Llama 3.3
  const response = await c.env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      ...aiMessages,
    ],
    max_tokens: 1024,
    temperature: 0.7,
  });

  const assistantMessage = (response as { response: string }).response;

  // Parse for grading result if present
  const gradeResult = parseGradeResult(assistantMessage);

  // Store assistant response in session
  await sessionStub.fetch('http://internal/message', {
    method: 'POST',
    body: JSON.stringify({
      role: 'assistant',
      content: assistantMessage,
      gradeResult,
    }),
  });

  // If we have a grade, store in KV for history
  if (gradeResult) {
    await c.env.GRADING_HISTORY.put(
      `grade:${id}:${Date.now()}`,
      JSON.stringify({
        sessionId: id,
        message: message.substring(0, 200),
        result: gradeResult,
        timestamp: Date.now(),
      }),
      { expirationTtl: 60 * 60 * 24 * 30 } // 30 days
    );
  }

  return c.json({
    sessionId: id,
    response: assistantMessage,
    gradeResult,
  });
});

// Get session history
app.get('/api/history/:sessionId', async (c) => {
  const sessionId = c.req.param('sessionId');
  const sessionStub = c.env.GRADING_SESSION.get(
    c.env.GRADING_SESSION.idFromName(sessionId)
  );

  const res = await sessionStub.fetch('http://internal/history');
  const history = await res.json();

  return c.json({ sessionId, history });
});

// Get grading statistics
app.get('/api/stats', async (c) => {
  const grades = await c.env.GRADING_HISTORY.list({ prefix: 'grade:' });

  const stats = {
    total: grades.keys.length,
    ratings: { EXCELLENT: 0, OK: 0, NEEDS_WORK: 0 },
  };

  for (const key of grades.keys.slice(0, 100)) {
    const data = await c.env.GRADING_HISTORY.get(key.name);
    if (data) {
      const parsed = JSON.parse(data);
      if (parsed.result?.rating) {
        stats.ratings[parsed.result.rating as keyof typeof stats.ratings]++;
      }
    }
  }

  return c.json(stats);
});

// Helper to parse grade result from AI response
function parseGradeResult(text: string): GradeResult | undefined {
  const ratingMatch = text.match(/\*\*(EXCELLENT|OK|NEEDS_WORK)\*\*/i) ||
                      text.match(/Rating:\s*(EXCELLENT|OK|NEEDS_WORK)/i) ||
                      text.match(/^(EXCELLENT|OK|NEEDS_WORK)/im);

  if (!ratingMatch) return undefined;

  const rating = ratingMatch[1].toUpperCase() as GradeResult['rating'];

  // Extract suggestions if present
  const suggestions: string[] = [];
  const suggestionMatches = text.matchAll(/[-•]\s*(.+?)(?=\n|$)/g);
  for (const match of suggestionMatches) {
    if (match[1].length > 10 && match[1].length < 200) {
      suggestions.push(match[1].trim());
    }
  }

  return {
    rating,
    rationale: text.substring(0, 500),
    suggestions: suggestions.slice(0, 5),
  };
}

export default app;

// Durable Object for session state
export class GradingSession implements DurableObject {
  private state: DurableObjectState;
  private sessions: Map<string, SessionState> = new Map();

  constructor(state: DurableObjectState) {
    this.state = state;
    this.state.blockConcurrencyWhile(async () => {
      const stored = await this.state.storage.get<SessionState>('session');
      if (stored) {
        this.sessions.set('default', stored);
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/message' && request.method === 'POST') {
      const message = await request.json() as GradingMessage;
      message.timestamp = Date.now();

      let session = this.sessions.get('default');
      if (!session) {
        session = {
          messages: [],
          created: Date.now(),
          lastUpdated: Date.now(),
        };
      }

      session.messages.push(message);
      session.lastUpdated = Date.now();

      // Keep only last 20 messages for context window
      if (session.messages.length > 20) {
        session.messages = session.messages.slice(-20);
      }

      this.sessions.set('default', session);
      await this.state.storage.put('session', session);

      return new Response('OK');
    }

    if (url.pathname === '/history') {
      const session = this.sessions.get('default');
      return new Response(JSON.stringify(session?.messages || []), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/clear' && request.method === 'POST') {
      this.sessions.delete('default');
      await this.state.storage.delete('session');
      return new Response('OK');
    }

    return new Response('Not found', { status: 404 });
  }
}
