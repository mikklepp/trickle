# Trickle - Email Distribution Application

Cloud-native web application for sending bulk emails individually through AWS SES with rate limiting, attachment support, and email event tracking.

## Quick Start

Deploy your own instance in 3 steps:

```bash
# 1. Install dependencies
pnpm install

# 2. Set credentials
export AUTH_USERNAME=admin
export AUTH_PASSWORD=your-secure-password

# 3. Deploy
pnpm cdk:deploy
```

Your app will be available at `https://{username}.trickle.qed.fi`

See [DEPLOYMENT.md](./DEPLOYMENT.md) for detailed deployment instructions.

## Project Structure

This is an **pnpm workspaces monorepo** with three main workspaces:

```
trickle/
├── package.json                # Root workspace config & orchestration scripts
├── pnpm-lock.yaml              # Single lock file for all workspaces
├── backend/                    # Lambda function code
│   ├── functions/
│   │   ├── api/               # API Lambda handlers
│   │   └── sender/            # Send pipeline (Step Functions tasks)
│   └── package.json           # Backend dependencies
├── cdk/                        # AWS CDK infrastructure
│   ├── bin/                   # CDK app entry point
│   ├── lib/                   # Infrastructure code
│   └── package.json           # CDK dependencies
├── frontend/                   # React web application
│   ├── src/                   # TypeScript/React components
│   └── package.json           # Frontend dependencies
└── scripts/                    # Utility scripts
    └── logs.sh                # CloudWatch logs streaming
```

## Prerequisites

- **Node.js 24+** and pnpm (`corepack enable`, or see pnpm.io)
- **AWS CLI** configured with credentials
- **AWS Account** with:
  - SES access (at least sandbox or verified domain)
  - Ability to create Lambda, DynamoDB, API Gateway, CloudFront, etc.
  - Route53 hosted zone for custom domain (optional, required for DNS)

## Core Features

- ✅ **Bulk Email Distribution** - Send to multiple recipients with rate limiting
- ✅ **Rich Email Content** - HTML support with attachments
- ✅ **Rate Limiting** - Configurable emails/minute to respect SES limits
- ✅ **Event Tracking** - Track bounces, complaints, opens, clicks from SES
- ✅ **Job Management** - Monitor send progress, view failures, retry logic
- ✅ **Web Dashboard** - Real-time status, email logs, configuration
- ✅ **Authentication** - Simple JWT-based auth with username/password

## Documentation

| Document | Purpose |
|----------|---------|
| [DEPLOYMENT.md](./DEPLOYMENT.md) | **→ START HERE** - Comprehensive deployment & infrastructure guide |
| [SPECIFICATION.md](./SPECIFICATION.md) | Architecture, features, API endpoints, data models |
| [.github/CICD_SETUP.md](./.github/CICD_SETUP.md) | GitHub Actions CI/CD setup with AWS OIDC |
| [.github/WORKFLOWS.md](./.github/WORKFLOWS.md) | GitHub workflow documentation |
| [cdk/README.md](./cdk/README.md) | CDK-specific commands and structure |

## Common Commands

All commands run from the project root:

```bash
# Development
pnpm run dev                  # Watch mode for backend + frontend + CDK

# Building & Validation
pnpm run typecheck           # TypeScript validation
pnpm run build               # Build all workspaces
pnpm run format              # Auto-format code

# Deployment
pnpm cdk:deploy              # Build + deploy to AWS
pnpm run diff                # Show CloudFormation diff
pnpm run destroy             # Delete AWS stack (careful!)

# Monitoring
pnpm run logs                # Stream CloudWatch logs from all Lambdas
pnpm run logs:api            # Stream API Lambda logs only
```

## Architecture Overview

**Frontend** (React)
- Single-page app for composing and monitoring emails
- Real-time job status tracking
- Email event logs with filtering

**Backend** (Node.js Lambda)
- Email API: `/auth`, `/senders`, `/email/send`, `/email/status`, `/email/events`, `/config`
- Send pipeline: one Step Functions execution per job sends each recipient at most once, one job at a time
- SES integration: Sends emails via AWS SES v2 API

**Database** (DynamoDB)
- `Jobs` table: Send jobs and status tracking
- `Recipients` table: Per-recipient send state (pending, sent, failed, unconfirmed)
- `Config` table: Per-user rate limit configuration
- Global Secondary Index for querying by timestamp

**Infrastructure** (AWS CDK)
- API Gateway v2 (HTTP API) with custom domain
- CloudFront + S3 for frontend hosting
- Step Functions for rate-limited, at-most-once email delivery
- Route53 for DNS management
- ACM certificates for HTTPS

## Deployment Stages

Each developer can deploy isolated stages:

```bash
# Personal development
pnpm cdk:deploy              # Uses your username as stage

# Specific stage
CDK_STAGE=alice pnpm cdk:deploy
CDK_STAGE=staging pnpm cdk:deploy
CDK_STAGE=production pnpm cdk:deploy
```

Each stage has:
- Separate Lambda functions
- Separate DynamoDB tables
- Separate S3 buckets
- Separate custom domain (e.g., `staging.trickle.qed.fi`)

## Next Steps

1. **First time?** Read [DEPLOYMENT.md](./DEPLOYMENT.md)
2. **Want to deploy?** Set `AUTH_USERNAME` and `AUTH_PASSWORD` env vars, then run `pnpm cdk:deploy`
3. **Want to contribute?** Run `pnpm run dev` for watch mode
4. **Need CI/CD?** Follow [.github/CICD_SETUP.md](./.github/CICD_SETUP.md)

## Support & Issues

- **Infrastructure questions?** Check [DEPLOYMENT.md](./DEPLOYMENT.md) troubleshooting section
- **Feature questions?** See [SPECIFICATION.md](./SPECIFICATION.md)
- **CI/CD issues?** See [.github/CICD_SETUP.md](./.github/CICD_SETUP.md)

## License

See LICENSE file (if applicable)
