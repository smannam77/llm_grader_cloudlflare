# AI Code Grader

An AI-powered code grading assistant built on Cloudflare's edge infrastructure.

## Features

- **LLM-Powered Grading**: Uses Llama 3.3 (70B) via Workers AI for intelligent code review
- **Real-time Chat Interface**: Interactive chat UI for submitting code and receiving feedback
- **Session Memory**: Durable Objects maintain conversation context across messages
- **Grading History**: KV storage tracks all grades with statistics
- **Structured Feedback**: Ratings (EXCELLENT/OK/NEEDS_WORK) with detailed suggestions

## Architecture

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│  Cloudflare     │────▶│  Cloudflare      │────▶│  Workers AI     │
│  Pages (Chat UI)│     │  Worker          │     │  (Llama 3.3)    │
└─────────────────┘     └──────────────────┘     └─────────────────┘
                               │
                        ┌──────┴──────┐
                        ▼             ▼
                 ┌──────────┐  ┌──────────┐
                 │  Durable │  │    KV    │
                 │  Objects │  │  Storage │
                 └──────────┘  └──────────┘
                  (Sessions)    (History)
```

## Components

| Requirement | Implementation |
|-------------|----------------|
| LLM | Workers AI with Llama 3.3 70B |
| Workflow/Coordination | Cloudflare Worker + Hono framework |
| User Input | Chat interface via static Pages |
| Memory/State | Durable Objects (session) + KV (history) |

## Setup

### Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/)
- Cloudflare account

### Installation

```bash
# Install dependencies
npm install

# Login to Cloudflare
wrangler login

# Create KV namespace
wrangler kv:namespace create GRADING_HISTORY
wrangler kv:namespace create GRADING_HISTORY --preview

# Update wrangler.toml with the KV namespace IDs from above
```

### Development

```bash
# Run locally
npm run dev
```

Visit `http://localhost:8787` to use the app.

### Deployment

```bash
# Deploy to Cloudflare
npm run deploy
```

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/chat` | POST | Send message and get AI response |
| `/api/history/:sessionId` | GET | Get conversation history |
| `/api/stats` | GET | Get grading statistics |
| `/api/health` | GET | Health check |

## Usage

1. Open the app in your browser
2. Paste your code in the chat input
3. Click "Grade" or press Cmd/Ctrl + Enter
4. Receive AI feedback with rating and suggestions
5. Continue the conversation for follow-up questions

## Tech Stack

- **Runtime**: Cloudflare Workers
- **AI**: Workers AI (Llama 3.3 70B Instruct)
- **Framework**: Hono
- **State**: Durable Objects + Workers KV
- **Frontend**: Vanilla HTML/CSS/JS


## Other Notes

-Based on https://github.com/smannam77/chem169_llm_grader
