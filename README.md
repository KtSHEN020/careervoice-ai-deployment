# CareerVoice AI

**Tell it about your career. It finds jobs that fit, and explains why.**

CareerVoice AI is a bilingual (English and Simplified Chinese) web app that turns a description of your experience and goals into a structured career profile, searches current Australian job listings, and ranks them with plain-language explanations.

> **Live app:** [ktshen020.github.io/careervoice-ai-deployment](https://ktshen020.github.io/careervoice-ai-deployment/)
> A public demo is in development. Sign-in is currently limited to approved testers. To request access, email **careervoiceai@gmail.com**.

## What it does

- **Understands you in your own words.** Type, speak into your browser's microphone, or upload a CV (TXT, DOCX or PDF).
- **Builds a career profile.** It pulls out your skills, experience, target roles and preferences, and lets you review and correct them before anything else happens.
- **Searches real job listings.** It searches current Australian listings (through Adzuna) using the roles in your profile.
- **Ranks and explains.** It shows ranked recommendations with the reasons behind them, missing skills, and details worth checking.
- **Works in two languages.** The whole interface, and the explanations, are available in English and Simplified Chinese.
- **Two modes.** *Standard* mode uses a local AI model (Qwen through Ollama) on the computer running the backend. *AI-assisted* mode uses OpenAI.

## How it works

```mermaid
flowchart LR
    U(["You"]) --> F["React app<br/>GitHub Pages"]
    F --> B["FastAPI backend<br/>Render when hosted"]
    F -->|email sign-in| S["Supabase<br/>sign-in and data"]
    B --> S
    B --> J["Adzuna<br/>job listings"]
    B --> O["OpenAI<br/>AI-assisted, voice, scans"]
    B -.-> L["Local Qwen model<br/>Standard mode"]

    classDef you fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b;
    classDef app fill:#ecfdf5,stroke:#059669,color:#064e3b;
    classDef ext fill:#f8fafc,stroke:#64748b,color:#0f172a;
    classDef local fill:#fff7ed,stroke:#ea580c,color:#7c2d12,stroke-dasharray: 4 3;
    class U you;
    class F,B app;
    class S,J,O ext;
    class L local;
```

The dashed box needs Ollama on the computer running the backend, so it isn't available on the hosted site.

1. You sign in with a one-time code sent to your approved email address.
2. You describe your career by typing, speaking or uploading a document.
3. The backend extracts a structured profile, which you review and confirm.
4. It searches Adzuna for jobs matching your target roles.
5. It ranks the results and explains each recommendation.

Most accounts have a daily allowance for AI-assisted actions.

## Tech stack

| Part | Technology |
| --- | --- |
| Frontend | React, TypeScript, Vite |
| Backend | Python, FastAPI, managed with `uv` |
| Sign-in and data | Supabase (email one-time codes, PostgreSQL) |
| AI | OpenAI (AI-assisted mode); Qwen 3.5 4B through Ollama (Standard mode, local) |
| Job data | Adzuna API |
| Hosting | GitHub Pages (frontend), Render (backend) |
| Testing | pytest, Vitest, Ruff, ESLint |

## How it was built

I designed and directed CareerVoice AI. I set the goals, made the product and technical decisions, and reviewed every change before it went in. Generative AI wrote most of the code under my direction; I tested its work, asked for changes, and decided what shipped.

## Project history

- **Version 1** was a [Streamlit](https://streamlit.io/) prototype, built from separate component projects for profile extraction, job collection, recommendation and orchestration.
- **Version 2**, the current app, rebuilt it as a React frontend with a FastAPI backend, keeping those components as integrated packages under [`packages/`](packages/).

The original Streamlit prototype is still included and can be run locally. Its hosted deployment has been retired.

## Current limitations

**Access and hosting**
- Sign-in is limited to approved testers while the public demo is being built.
- On the hosted site, choose AI-assisted for profile extraction and ranking. Standard requires Ollama on the computer running the backend.
- The backend runs on a free hosting plan and sleeps when idle, so the first request can take about a minute.

**Functionality**
- Job requirements such as work rights or location aren't always checked reliably yet, so check important conditions on the listing itself.
- Location search can be sensitive to wording: in one search, "Norwood Adelaide" returned no listings while "Adelaide" did.
- Profiles written in Chinese may not search correctly on the hosted site, because some terms need the local model for translation.
- Each search covers a limited number of listings, and AI-assisted ranking reviews only the strongest 10 candidates.
- Standard extraction can miss some skills or role details mentioned in your text.
- Results aren't saved between visits, and the React app can't download them yet.
- Browser testing so far has been done in Safari.

## Running it locally

You'll need Python with [`uv`](https://docs.astral.sh/uv/), Node.js, a Supabase project, and API keys for OpenAI and Adzuna. [Ollama](https://ollama.com/) is optional, for Standard mode.

The [technical guide](docs/technical-guide.md) covers setup, configuration, security, testing and deployment in detail.

## Repository layout

| Folder | Contents |
| --- | --- |
| [`frontend/`](frontend/) | React app |
| [`backend/`](backend/) | FastAPI backend |
| [`packages/`](packages/) | The five integrated Python components |
| [`supabase/`](supabase/) | Database migrations |
| [`tests/`](tests/) | Repository-level tests |
| [`docs/`](docs/) | Technical guide and project records |

## Contact

Questions, feedback or access requests: **careervoiceai@gmail.com**
