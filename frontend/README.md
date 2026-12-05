# CareerVoice AI Frontend

The React/TypeScript/Vite frontend provides email OTP sign-in, English and
Simplified Chinese interfaces, career-profile extraction and review, job search,
recommendations, and daily usage display. It calls the FastAPI backend for
application authorization and workflow processing.

See the technical guide for [shared architecture](../docs/technical-guide.md#components),
[backend setup](../docs/technical-guide.md#local-development), and
[security requirements](../docs/technical-guide.md#security).

## Dependencies and tools

[package.json](package.json) defines the existing dependencies and scripts:

- React and React DOM for the UI
- `@supabase/supabase-js` for browser authentication and sessions
- TypeScript, Vite, and `@vitejs/plugin-react` for development and builds
- Vitest with Node unit tests and React Testing Library/user-event/jsdom component tests
- ESLint with TypeScript, React Hooks, and React Refresh rules

The GitHub Pages workflow uses Node.js 22. Use the existing `package-lock.json`
with npm and the checked-in tool configuration.

## Public configuration and backend connection

Set local frontend settings in ignored `frontend/.env.local`. The public names
are listed in [.env.example](.env.example) and read by [src/config.ts](src/config.ts):

| Variable | Requirement |
| --- | --- |
| `VITE_SUPABASE_URL` | Required for frontend authentication |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Required for frontend authentication; publishable key only |
| `VITE_API_BASE_URL` | API base URL; defaults to `http://127.0.0.1:8000` locally; set the intended backend URL for hosted builds |

These values are browser-visible and included in the frontend build. Never use
private Supabase service-role/admin keys, database passwords, or external API
secrets here.

The FastAPI backend must be running and configured for Supabase authentication,
application-user authorization, and the services being used. Backend CORS must
allow the frontend origin; its local defaults cover port 5173. See the
[runtime configuration](../docs/technical-guide.md#runtime-configuration) section of the technical guide for backend variables.

## Local development

From `frontend/`:

```bash
npm ci
npm run dev
```

Use the address printed by Vite. Start FastAPI in a separate terminal using the
[backend instructions](../docs/technical-guide.md#fastapi-backend).

## Tests, build, and lint

From `frontend/`:

```bash
npm test
npm run build
npm run lint
```

These run Vitest, TypeScript followed by Vite, and ESLint respectively.
The build output is `frontend/dist`. For frontend dependency changes, also run
`npm audit` and review lockfile changes.

[vitest.config.ts](vitest.config.ts) separates Node unit tests from
`*.component.test.tsx` files running in jsdom. It disables environment-file loading
and supplies synthetic public configuration. [component-setup.ts](src/test/component-setup.ts)
blocks real Supabase initialization and unexpected fetch/XHR/WebSocket/EventSource
calls. Workflow fixtures provide synthetic sessions, bearer-token ownership, deferred
HTTP responses and multipart bodies; media tests use synthetic browser boundaries.
These guards apply to automated tests, not to a manually opened Vite application.

Focused examples, from `frontend/`:

```bash
npm test -- src/api/client.test.ts src/api/profile.test.ts src/request-lifecycle.test.ts src/auth/session-events.test.ts
npm test -- src/App.authorization.component.test.tsx src/App.workflow.component.test.tsx
npm test -- src/profile/DocumentWorkflow.component.test.tsx src/profile/VoiceRecorder.component.test.tsx
npm test -- src/recommendations/RecommendationResultsPanel.component.test.tsx src/LanguageToggle.component.test.tsx
```

The tests exercise actual components and deterministic SDK/HTTP/media boundaries.
They do not prove native browser focus visibility, responsive geometry, microphone
permission timing, codec/playback support, real PDF parsing or live service behavior.

## Workflow behavior

- Approved email OTP sign-in still requires FastAPI application-user authorization.
  Supabase events invalidate obsolete auth attempts and account workflow callbacks.
- Text/document extraction, voice transcription, search and recommendation POSTs
  forward the initiating Supabase ID to the shared dispatch guard. Same-user token
  refresh is accepted; a missing session or different current user rejects before fetch.
- Workflow request tickets suppress stale success/error/finish callbacks; synchronous
  workflow locks prevent duplicate workflow submissions. They do not undo already dispatched backend processing.
- Text, editable voice transcripts and TXT/DOCX/PDF inputs feed profile review and
  confirmation. Documents are limited to 5 MiB; voice uploads to 10 MiB. Supported
  scanned-PDF recognition and transcription require external AI access.
- Failed unchanged-input job retries preserve jobs. Editing inputs invalidates them;
  successful searches replace results, including with empty results. Recommendation
  submission clears earlier recommendations. Draft settings survive navigation.
- Voice permission, recorder events and transcription results are guarded against
  obsolete operations. Streams/tracks and object URLs are released on cleanup.
- The hamburger shares header layout space with the topbar instead of overlaying
  its heading; language buttons have inset keyboard focus-visible outlines.

## Recommendation localization contract

The [recommendation API model](../backend/app/api/v1/recommendations.py) accepts an
optional `rule_explanations` object with ordered `reasons` and `penalties` arrays.
Each event has a stable `code` and `parameters: { value: string }`. Events are emitted
at the existing rule explanation points in the
[integrated recommender](../packages/preference-aware-job-recommender/src/preference_aware_job_recommender/scoring.py),
then preserved through package serialization and API validation.

Supported codes: `matched_skills`, `matched_target_role`, `matched_experience`,
`matched_location`, `matched_work_type`, `matched_liked_area`, `matched_career_goal`,
`disliked_area`, and `hard_constraint`. Order, duplicates, scores, original strings,
and ranking decisions are preserved. Existing responses may omit metadata or return
null. The display validates metadata and falls back to original strings for legacy,
malformed or unsupported events. It does not parse English prose or translate AI prose.

Switching ENG/简体中文 renders supported rule explanations and classifications from
existing results without a recommendation request. Known seniority/work-type values
have display translations; free-text skills, roles, locations and preferences are
preserved. Success/error status is stored as language-independent state and translated
at render time; loading labels also use the current UI language.

## Remaining verification and limitations

The recorded Safari session covered the workflow, final layout, and bilingual
recommendations. That session did not cover Chrome. Keyboard behavior has automated
coverage; native focus visibility requires manual confirmation where not recorded.
Browser versions and broader compatibility are not certified by these tests. Standard profile extraction can miss
explicitly mentioned skills/role details. Distinct same-user logins cannot be identified
completely by the user-ID guard or credential comparisons. Workflow results do not
persist across reloads, and stale-callback suppression is not backend cancellation.
The production build currently warns about a chunk over 500 kB.

Normal startup can initialize Supabase and attempt session restoration before any
user action. Microphone recording requires browser permission. Tests that use live
OTP, OpenAI, Adzuna, or a hosted database can send email, incur charges, or change
data. DevTools request blocking is not comprehensive
network isolation. Use an operator-verified contained environment for offline manual
checks; no standalone manual-browser mock harness is provided.

## GitHub Pages deployment

The [deployment workflow](../.github/workflows/deploy-pages.yml) runs on pushes to
`main` and manual dispatch. It uses Node.js 22, runs
`npm ci` and `npm run build`, and deploys `frontend/dist`. It supplies the three
`VITE_*` variables above from GitHub Actions variables; it does not
explicitly run tests, lint, or a security audit.

[vite.config.ts](vite.config.ts) sets the build base to
`/careervoice-ai-deployment/`. Pages serves the static frontend and requires a
separately hosted FastAPI backend. Current hosted URLs, variable settings, and
service availability require operator confirmation; the workflow alone does not
prove a successful live deployment.

## Interface compatibility

The React interface displays profiles, jobs, and recommendations but currently
has no result-download feature. Structured downloads remain available in the
[legacy Streamlit interface](../docs/technical-guide.md#legacy-streamlit-compatibility).
