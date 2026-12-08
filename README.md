<p align="center"><img src="apps/expo/assets/icon.png" alt="Weave logo" width="80"></p>

# Weave

Weave is an AI-native social app for meeting people through shared interests. Discover people you might connect with, join small real-world activities, and use Noa to turn an idea into a plan or find someone to share it with.

## Product preview

Screenshots are from the iPhone 16 simulator and show fictional demo accounts, original example posts and conversations, and actual app results. Click any screen to view it at full resolution.

### The core app

<table>
  <tr>
    <td align="center"><a href="screenshots/discovery/connections-feed.png"><img src="screenshots/discovery/connections-feed.png" alt="Personalized people discovery and posts from connections" width="210"></a><br>Home</td>
    <td align="center"><a href="screenshots/noa/conversation-home.png"><img src="screenshots/noa/conversation-home.png" alt="Noa chat and suggested prompts" width="210"></a><br>Noa</td>
    <td align="center"><a href="screenshots/discovery/explore.png"><img src="screenshots/discovery/explore.png" alt="Explore activities and interests" width="210"></a><br>Explore</td>
  </tr>
  <tr>
    <td align="center"><a href="screenshots/messages/inbox.png"><img src="screenshots/messages/inbox.png" alt="Direct and group conversations" width="210"></a><br>Messages</td>
    <td align="center"><a href="screenshots/profiles/your-profile.png"><img src="screenshots/profiles/your-profile.png" alt="Personal profile and photo posts" width="210"></a><br>Your profile</td>
    <td align="center"><a href="screenshots/profiles/member-profile.png"><img src="screenshots/profiles/member-profile.png" alt="Demo member profile with original posts" width="210"></a><br>Member profile</td>
  </tr>
</table>

### Discovery, matching, and Noa

<table>
  <tr>
    <td align="center"><a href="screenshots/discovery/interest-community.png"><img src="screenshots/discovery/interest-community.png" alt="Coffee community and related activities" width="210"></a><br>Interest community</td>
    <td align="center"><a href="screenshots/activities/join-success.png"><img src="screenshots/activities/join-success.png" alt="Joined a gallery activity" width="210"></a><br>Activity details</td>
    <td align="center"><a href="screenshots/introductions/sharing-preview.png"><img src="screenshots/introductions/sharing-preview.png" alt="Choose what to share before connecting" width="210"></a><br>Sharing preview</td>
  </tr>
  <tr>
    <td align="center"><a href="screenshots/noa/confirmed-matching-plan.png"><img src="screenshots/noa/confirmed-matching-plan.png" alt="Confirmed photography matching plan" width="210"></a><br>Matching plan</td>
    <td align="center"><a href="screenshots/noa/activity-search-result.png"><img src="screenshots/noa/activity-search-result.png" alt="Noa finds an existing coffee activity" width="210"></a><br>Activity search</td>
    <td align="center"><a href="screenshots/noa/multi-turn-clarification.png"><img src="screenshots/noa/multi-turn-clarification.png" alt="Noa clarifies the time before drafting an activity" width="210"></a><br>Noa follow-up</td>
  </tr>
</table>

## Core features

- Discover people, follow interest communities, and browse or filter nearby activities.
- Host an activity, join or request a spot, and coordinate with participants in a group discussion.
- Share text and photo posts, explore member profiles, and control who sees your content.
- Review introductions, choose what to share, and open a direct conversation after mutual agreement.

## Noa — AI social assistant

Noa can find existing activities, clarify missing details in a follow-up, and turn a natural-language request into an editable activity draft. It can build a matching plan from interests you choose and help you review resulting introductions. You decide when to publish, invite someone, or connect. Private memories are optional and can be edited or removed.

## Technical architecture

| Layer | Implementation |
| --- | --- |
| Client | Expo, React Native, Expo Router, and TypeScript for iOS and web |
| API and Noa | Python, FastAPI, and Pydantic for social workflows and server-side assistance |
| Storage | SQLite for application state and a separate location for uploaded media |
| Deployment | Docker Compose, Caddy, and EAS for iOS releases |

## Repository structure

| Directory | Contents |
| --- | --- |
| `apps/expo/` | Client screens, components, and bundled product assets |
| `apps/api/` | FastAPI, database schema and migrations, and Noa |
| `deploy/` | Production proxy configuration |
| `docs/` | Local setup, deployment, storage, privacy, and terms |
| `tests/` | API and client tests with synthetic fixtures |
| `screenshots/` | Reviewed product screenshots used on this page |

## Getting started

Use Node.js 22 and Python 3.11 or newer.

```sh
nvm use
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r apps/api/requirements.txt
cp -n .env.example .env
npm ci
```

Run these commands in separate terminals from the repository root.

```sh
# API terminal
source .venv/bin/activate
npm run dev:api

# Client terminal
export NODE_PATH="$PWD/apps/expo/node_modules:$PWD/node_modules"
npm run dev:expo
# For the browser, use npm run dev:expo:web instead.
```

The API listens on port 8000. Set `EXPO_PUBLIC_API_URL` in the client terminal if you use a different API origin or connect from a physical device. The [environment template](.env.example) documents server settings. Register a local account to explore the public checkout.

```sh
npm run build
node --test tests/*.test.mjs
SEED_SOCIALPERSONA_PREVIEW=0 python -m unittest discover -s tests -p 'test_*.py'
```

## Deployment

Copy `.env.production.example` to `.env.production` and set your API hostname, support email, JWT secret, and SMTP configuration. Keep secrets in the API environment.

```sh
docker compose --env-file .env.production -f compose.production.yml config --quiet
docker compose --env-file .env.production -f compose.production.yml up -d --build
```

See the [iOS release and deployment runbook](docs/ios-release.md) and the [storage and recovery guide](docs/data-storage.md).

## Third-party notices

See the [third-party notices](THIRD_PARTY_NOTICES.md) for photography, screenshot attribution, and dependency terms.
